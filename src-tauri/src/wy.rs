use serde_json::{json, Value};
use std::collections::HashMap;

use crate::bili::BILI_UA;
use crate::{ensure_main, http_client, url_encode, MusicInfo};

/// 网易云公开搜索：作为酷我的补充来源，返回与酷我一致的结构。
/// 普通搜索走云搜索，能拿到歌手、专辑、原唱标记和影视原声说明；
/// `lyric` 为 true 时走歌词搜索，命中的那一句放进 snippet。
#[tauri::command]
pub async fn search_wy(
    window: tauri::Window,
    keyword: String,
    limit: u32,
    page: Option<u32>,
    lyric: Option<bool>,
) -> Result<Vec<MusicInfo>, String> {
    ensure_main(&window)?;
    let keyword = keyword.trim();
    if keyword.is_empty() {
        return Ok(Vec::new());
    }

    let lyric = lyric.unwrap_or(false);
    let limit = limit.clamp(1, 50);
    // 歌词搜索只取第一页；按歌词命中时排序由接口给出，不需要翻页
    let offset = if lyric {
        0
    } else {
        page.unwrap_or(0).saturating_mul(limit)
    };

    // 普通搜索走云搜索：一次拿齐歌手、专辑、原唱标记和影视原声说明
    if !lyric {
        let songs = cloud_songs(keyword, 1, limit, offset).await?;
        return Ok(songs.iter().filter_map(map_cloud_song).collect());
    }

    // 歌词搜索：search/get 给出命中的整行歌词，云搜索给出原唱/影视标记（切句片段不完整，
    // 所以不用它拼 snippet），两个请求并行，按歌曲 id 把标记合并到片段结果上
    let (lines, meta) = tokio::join!(
        fetch_lyric_songs(keyword, limit),
        cloud_songs(keyword, 1006, limit, 0),
    );
    let songs = lines?;
    let mut marks = HashMap::new();
    if let Ok(list) = meta {
        for song in &list {
            if let Some(id) = song.get("id").and_then(Value::as_u64) {
                marks.insert(id.to_string(), (cover_type(song), song_aliases(song)));
            }
        }
    }
    let mut tracks: Vec<MusicInfo> = songs.iter().filter_map(map_lyric_song).collect();
    for track in &mut tracks {
        if let Some((cover, tags)) = marks.get(&track.id) {
            track.cover_type = *cover;
            if !tags.is_empty() {
                track.tags = tags.clone();
            }
        }
    }

    Ok(tracks)
}

/// 云搜索：普通搜索与歌词搜索的元信息都从这里取，字段是紧凑结构（ar/al/dt）
async fn cloud_songs(
    keyword: &str,
    api_type: u32,
    limit: u32,
    offset: u32,
) -> Result<Vec<Value>, String> {
    let client = http_client(15)?;
    let response = client
        .post("https://music.163.com/api/cloudsearch/pc")
        .header("Referer", "https://music.163.com")
        .header("User-Agent", BILI_UA)
        .form(&[
            ("s", keyword.to_string()),
            ("type", api_type.to_string()),
            ("limit", limit.to_string()),
            ("offset", offset.to_string()),
        ])
        .send()
        .await
        .map_err(|err| format!("网易云搜索失败：{err}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "网易云搜索失败：HTTP {}",
            response.status().as_u16()
        ));
    }
    let search: Value = response
        .json()
        .await
        .map_err(|err| format!("网易云搜索结果解析失败：{err}"))?;
    // 风控或参数错误时接口仍返回 HTTP 200，只给一个业务错误码（如 -462）
    check_api_code(&search)?;
    Ok(search
        .pointer("/result/songs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

/// 网易云接口的业务错误码：有 code 且不是 200 时按失败处理，避免静默变成空结果
fn check_api_code(search: &Value) -> Result<(), String> {
    if let Some(code) = search.get("code").and_then(Value::as_i64) {
        if code != 200 {
            return Err(format!("网易云搜索失败：接口返回 {code}"));
        }
    }
    Ok(())
}

/// 歌词搜索：search/get 能给出命中的整行歌词，云搜索给的是切句后的残缺片段
async fn fetch_lyric_songs(keyword: &str, limit: u32) -> Result<Vec<Value>, String> {
    let url = format!(
        "https://music.163.com/api/search/get?s={}&type=1006&limit={limit}&offset=0",
        url_encode(keyword)
    );
    let client = http_client(15)?;
    let response = client
        .get(&url)
        .header("Referer", "https://music.163.com")
        .header("User-Agent", BILI_UA)
        .send()
        .await
        .map_err(|err| format!("网易云搜索失败：{err}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "网易云搜索失败：HTTP {}",
            response.status().as_u16()
        ));
    }
    let search: Value = response
        .json()
        .await
        .map_err(|err| format!("网易云搜索结果解析失败：{err}"))?;
    check_api_code(&search)?;
    Ok(search
        .pointer("/result/songs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

/// 网易云的原唱标记：1 原唱、2 翻唱、3/0 未知
fn cover_type(song: &Value) -> Option<u8> {
    song.get("originCoverType")
        .and_then(Value::as_u64)
        .map(|value| value as u8)
}

/// 影视原声、主题曲等说明，搜歌接口叫 alias，云搜索和专辑接口叫 alia
fn song_aliases(song: &Value) -> Vec<String> {
    ["alia", "alias"]
        .iter()
        .find_map(|key| song.get(*key).and_then(Value::as_array))
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// 云搜索的紧凑结构：ar 歌手、al 专辑、dt 毫秒
fn map_cloud_song(song: &Value) -> Option<MusicInfo> {
    map_compact_song(song, "", "")
}

/// search/get 的歌词搜索结果：整行片段放在 lyrics 里
fn map_lyric_song(song: &Value) -> Option<MusicInfo> {
    let id = song.get("id").and_then(Value::as_u64)?;
    if id == 0 {
        return None;
    }
    let singer = song
        .get("artists")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|artist| artist.get("name").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default();
    let album = song.get("album");
    let album_name = album
        .and_then(|value| value.get("name"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let album_id = album
        .and_then(|value| value.get("id"))
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .to_string();
    // 接口返回的是毫秒，统一转成和酷我一致的 mm:ss
    let seconds = song.get("duration").and_then(Value::as_u64).unwrap_or(0) / 1000;
    Some(MusicInfo {
        id: id.to_string(),
        name: song
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("未知歌曲")
            .to_string(),
        singer: if singer.is_empty() {
            "未知歌手".to_string()
        } else {
            singer
        },
        album_name,
        album_id,
        source: "wy".to_string(),
        songmid: id.to_string(),
        interval: format!("{}:{:02}", seconds / 60, seconds % 60),
        types: Vec::new(),
        img: None,
        other_source: None,
        type_url: json!({}),
        play_count: None,
        cover_type: None,
        tags: song_aliases(song),
        snippet: lyric_snippet(song),
    })
}

/// 专辑详情：/api/v1/album/{id} 返回紧凑结构（ar 歌手、al 专辑、dt 毫秒），
/// 曲目顺序就是专辑曲序。酷我专辑接口需要额外 token，暂不在这里支持。
#[tauri::command]
pub async fn album_songs(
    window: tauri::Window,
    album_id: String,
) -> Result<Vec<MusicInfo>, String> {
    ensure_main(&window)?;
    let album_id = album_id.trim();
    // 只接受纯数字 id，避免把外部输入拼进 URL
    if album_id.is_empty() || !album_id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Ok(Vec::new());
    }
    let url = format!("https://music.163.com/api/v1/album/{album_id}");

    let client = http_client(15)?;
    let response = client
        .get(&url)
        .header("Referer", "https://music.163.com")
        .header("User-Agent", BILI_UA)
        .send()
        .await
        .map_err(|err| format!("专辑信息获取失败：{err}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "专辑信息获取失败：HTTP {}",
            response.status().as_u16()
        ));
    }
    let detail: Value = response
        .json()
        .await
        .map_err(|err| format!("专辑信息解析失败：{err}"))?;
    let album_name = detail
        .pointer("/album/name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let songs = detail
        .get("songs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    Ok(songs
        .iter()
        .filter_map(|song| map_compact_song(song, album_name, album_id))
        .collect())
}

/// 云搜索与专辑详情共用的紧凑结构：ar 歌手、al 专辑、dt 毫秒
fn map_compact_song(
    song: &Value,
    fallback_album: &str,
    fallback_album_id: &str,
) -> Option<MusicInfo> {
    let id = song.get("id").and_then(Value::as_u64)?;
    if id == 0 {
        return None;
    }
    let singer = song
        .get("ar")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|artist| artist.get("name").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default();
    let album = song.get("al");
    let album_name = album
        .and_then(|value| value.get("name"))
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .unwrap_or(fallback_album)
        .to_string();
    let album_id = album
        .and_then(|value| value.get("id"))
        .and_then(Value::as_u64)
        .filter(|id| *id > 0)
        .map(|id| id.to_string())
        .unwrap_or_else(|| fallback_album_id.to_string());
    // 接口返回的是毫秒，统一转成和酷我一致的 mm:ss
    let seconds = song.get("dt").and_then(Value::as_u64).unwrap_or(0) / 1000;
    Some(MusicInfo {
        id: id.to_string(),
        name: song
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("未知歌曲")
            .to_string(),
        singer: if singer.is_empty() {
            "未知歌手".to_string()
        } else {
            singer
        },
        album_name,
        album_id,
        source: "wy".to_string(),
        songmid: id.to_string(),
        interval: format!("{}:{:02}", seconds / 60, seconds % 60),
        types: Vec::new(),
        img: None,
        other_source: None,
        type_url: json!({}),
        play_count: None,
        cover_type: cover_type(song),
        tags: song_aliases(song),
        snippet: None,
    })
}

/// 歌词搜索命中的片段：新版接口把整段歌词放在 {txt, range} 里，
/// range 是命中片段在整段歌词中的字符下标（不是字节），取它所在的那一行；
/// 旧版接口直接给带 <b> 高亮标记的行数组，两种都兼容
fn lyric_snippet(song: &Value) -> Option<String> {
    let lyrics = song.get("lyrics")?;
    if let Some(txt) = lyrics.get("txt").and_then(Value::as_str) {
        let chars = txt.chars().collect::<Vec<_>>();
        let start = lyrics
            .get("range")
            .and_then(Value::as_array)
            .and_then(|ranges| ranges.first())
            .and_then(|range| range.get("first"))
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize;
        let start = start.min(chars.len());
        let line_start = chars[..start]
            .iter()
            .rposition(|c| *c == '\n')
            .map_or(0, |index| index + 1);
        let line_end = chars[start..]
            .iter()
            .position(|c| *c == '\n')
            .map_or(chars.len(), |index| start + index);
        let line = chars[line_start..line_end].iter().collect::<String>();
        let line = line.trim();
        if !line.is_empty() {
            return clean_snippet(line);
        }
        // 命中位置落在空行上时，退回第一句非空歌词
        let first = txt.lines().map(str::trim).find(|line| !line.is_empty())?;
        return clean_snippet(first);
    }
    lyrics
        .as_array()
        .and_then(|lines| lines.first())
        .and_then(Value::as_str)
        .and_then(clean_snippet)
}

/// 歌词片段带 <b> 高亮标记，去掉标签并压成一行
fn clean_snippet(raw: &str) -> Option<String> {
    let text = raw
        .replace("<b>", "")
        .replace("</b>", "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

#[cfg(test)]
mod tests {
    use super::{clean_snippet, lyric_snippet, map_cloud_song, map_compact_song};
    use serde_json::json;

    #[test]
    fn snippet_strips_highlight_tags() {
        assert_eq!(
            clean_snippet("就算大雨让</b>整<b>座城市颠倒").as_deref(),
            Some("就算大雨让整座城市颠倒")
        );
    }

    #[test]
    fn snippet_collapses_whitespace_and_drops_blank() {
        assert_eq!(
            clean_snippet("  越过山丘   虽然已白了头 ").as_deref(),
            Some("越过山丘 虽然已白了头")
        );
        assert_eq!(clean_snippet(" <b> </b> "), None);
    }

    #[test]
    fn snippet_picks_line_at_char_offset() {
        let song = json!({
            "lyrics": {
                "txt": "第一行\n轻轻地爱你 轻轻地爱你\n第三行",
                "range": [{ "first": 4, "second": 9 }],
            }
        });
        assert_eq!(
            lyric_snippet(&song).as_deref(),
            Some("轻轻地爱你 轻轻地爱你")
        );
    }

    #[test]
    fn snippet_handles_offset_in_middle_of_line() {
        let song = json!({
            "lyrics": { "txt": "第一行\n轻轻的看你\n第三行", "range": [{ "first": 8, "second": 10 }] }
        });
        assert_eq!(lyric_snippet(&song).as_deref(), Some("轻轻的看你"));
    }

    #[test]
    fn snippet_falls_back_to_first_non_empty_line() {
        let song = json!({ "lyrics": { "txt": "\n\n家\n", "range": [] } });
        assert_eq!(lyric_snippet(&song).as_deref(), Some("家"));
        assert_eq!(lyric_snippet(&json!({})), None);
    }

    #[test]
    fn snippet_supports_legacy_line_array() {
        let song = json!({ "lyrics": ["就算大雨让</b>整<b>座城市颠倒", "第二句"] });
        assert_eq!(
            lyric_snippet(&song).as_deref(),
            Some("就算大雨让整座城市颠倒")
        );
    }

    #[test]
    fn album_song_maps_compact_fields() {
        let song = json!({
            "id": 109452,
            "name": "吾乡印象",
            "dt": 492693,
            "no": 1,
            "ar": [{ "name": "罗大佑" }, { "name": "某合唱团" }],
            "al": { "id": 10848, "name": "家" },
        });
        let track = map_compact_song(&song, "", "").expect("应当映射成功");
        assert_eq!(track.id, "109452");
        assert_eq!(track.name, "吾乡印象");
        assert_eq!(track.singer, "罗大佑/某合唱团");
        assert_eq!(track.album_name, "家");
        assert_eq!(track.album_id, "10848");
        assert_eq!(track.interval, "8:12");
        assert_eq!(track.source, "wy");
    }

    #[test]
    fn album_song_falls_back_to_parent_album_and_skips_zero_id() {
        let song = json!({ "id": 1, "name": "歌", "dt": 60000, "ar": [] });
        let track = map_compact_song(&song, "家", "10848").expect("应当映射成功");
        assert_eq!(track.album_name, "家");
        assert_eq!(track.album_id, "10848");
        assert_eq!(track.singer, "未知歌手");
        assert_eq!(track.interval, "1:00");
        assert!(map_compact_song(&json!({ "id": 0, "name": "x" }), "家", "1").is_none());
    }

    #[test]
    fn cloud_song_keeps_cover_type_and_alias() {
        let song = json!({
            "id": 303140,
            "name": "富士山下",
            "dt": 259000,
            "ar": [{ "name": "陈奕迅" }],
            "al": { "id": 1, "name": "What's Going On…?" },
            "originCoverType": 1,
            "alia": ["《爱情呼叫转移》电影主题曲"],
        });
        let track = map_cloud_song(&song).expect("应当映射成功");
        assert_eq!(track.cover_type, Some(1));
        assert_eq!(track.tags, vec!["《爱情呼叫转移》电影主题曲".to_string()]);
        assert_eq!(track.snippet, None);
    }
}
