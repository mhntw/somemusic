use tauri::Manager;

use crate::ensure_main;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalMedia {
    cover: Option<String>,
    lyric: Option<String>,
}

// 已下载文件内嵌封面统一缩到 400px 再编码成 JPEG：原图常见 1000px 以上，
// 直接转 base64 传进页面会占用大量内存；原图本来就小则原样返回，避免二次压缩
const LOCAL_COVER_MAX: u32 = 400;
const LOCAL_COVER_QUALITY: u8 = 80;

fn cover_data_url(bytes: &[u8], mime: &str) -> String {
    use base64::Engine as _;
    use std::io::Cursor;

    let encode = |data: &[u8]| base64::engine::general_purpose::STANDARD.encode(data);
    if let Ok(image) = image::load_from_memory(bytes) {
        if image.width() <= LOCAL_COVER_MAX && image.height() <= LOCAL_COVER_MAX {
            return format!("data:{mime};base64,{}", encode(bytes));
        }
        let scaled = image.resize(
            LOCAL_COVER_MAX,
            LOCAL_COVER_MAX,
            image::imageops::FilterType::Lanczos3,
        );
        let mut out = Vec::new();
        let encoded = image::codecs::jpeg::JpegEncoder::new_with_quality(
            &mut Cursor::new(&mut out),
            LOCAL_COVER_QUALITY,
        )
        .encode_image(&scaled.to_rgb8())
        .is_ok();
        if encoded {
            return format!("data:image/jpeg;base64,{}", encode(&out));
        }
    }
    // 解码失败（格式异常）时退回原图，至少不让封面丢失
    format!("data:{mime};base64,{}", encode(bytes))
}

#[tauri::command]
pub async fn get_local_media(window: tauri::Window, path: String) -> Result<LocalMedia, String> {
    ensure_main(&window)?;
    use lofty::file::TaggedFileExt;
    use lofty::tag::ItemKey;

    let file_path = std::path::PathBuf::from(&path);
    if !file_path.is_file() {
        return Err("文件不存在".to_string());
    }

    let mut cover = None;
    let mut lyric = None;

    if let Ok(tagged) = lofty::read_from_path(&file_path) {
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            for key in [ItemKey::Lyrics, ItemKey::UnsyncLyrics] {
                if let Some(value) = tag.get_string(key) {
                    if !value.trim().is_empty() {
                        lyric = Some(value.to_string());
                        break;
                    }
                }
            }
            if let Some(picture) = tag.pictures().first() {
                let mime = picture
                    .mime_type()
                    .map(|mime| mime.as_str().to_string())
                    .unwrap_or_else(|| "image/jpeg".to_string());
                cover = Some(cover_data_url(picture.data(), &mime));
            }
        }
    }

    if lyric.is_none() {
        let lrc_path = file_path.with_extension("lrc");
        if let Ok(text) = std::fs::read_to_string(&lrc_path) {
            if !text.trim().is_empty() {
                lyric = Some(text);
            }
        }
    }

    if cover.is_none() {
        for ext in ["jpg", "jpeg", "png"] {
            let image_path = file_path.with_extension(ext);
            if let Ok(bytes) = std::fs::read(&image_path) {
                let mime = if ext == "png" {
                    "image/png"
                } else {
                    "image/jpeg"
                };
                cover = Some(cover_data_url(&bytes, mime));
                break;
            }
        }
    }

    Ok(LocalMedia { cover, lyric })
}

/// 主窗口播放已下载的本地歌曲前按需放行资产协议，避免任意本地文件被页面读取
#[tauri::command]
pub fn allow_local_file(
    app: tauri::AppHandle,
    window: tauri::Window,
    path: String,
) -> Result<(), String> {
    ensure_main(&window)?;
    const AUDIO_EXTS: [&str; 10] = [
        "mp3", "flac", "m4a", "aac", "wav", "ogg", "opus", "wma", "aiff", "ape",
    ];
    let file_path = std::fs::canonicalize(&path).map_err(|_| "文件不存在".to_string())?;
    let ext = file_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !AUDIO_EXTS.contains(&ext.as_str()) {
        return Err("仅支持播放本地音频文件".to_string());
    }
    app.asset_protocol_scope()
        .allow_file(&file_path)
        .map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cover_data_url_shrinks_large_image() {
        let image = image::RgbaImage::from_fn(800, 600, |x, y| {
            image::Rgba([(x % 256) as u8, (y % 256) as u8, 128, 255])
        });
        let mut png = Vec::new();
        image
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .expect("encode png");

        let url = cover_data_url(&png, "image/png");
        assert!(url.starts_with("data:image/jpeg;base64,"));
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(url.trim_start_matches("data:image/jpeg;base64,"))
            .expect("decode base64");
        let decoded = image::load_from_memory(&bytes).expect("load jpeg");
        // 800x600 等比缩到长边 400
        assert_eq!((decoded.width(), decoded.height()), (400, 300));
    }

    #[test]
    fn cover_data_url_keeps_small_image() {
        let image = image::RgbImage::from_pixel(200, 200, image::Rgb([10, 20, 30]));
        let mut png = Vec::new();
        image
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .expect("encode png");

        let url = cover_data_url(&png, "image/png");
        // 原图不超过 400px：保留原始编码，不做二次压缩
        assert_eq!(
            url,
            format!("data:image/png;base64,{}", {
                use base64::Engine as _;
                base64::engine::general_purpose::STANDARD.encode(&png)
            })
        );
    }
}
