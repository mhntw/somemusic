<script setup>
// 左侧导航：只负责展示与转发点击，当前页面状态仍由 App.vue 持有。
defineProps({
  activeNav: { type: String, default: 'search' },
  listTab: { type: String, default: 'temp' },
  // 有喜欢的歌曲时才显示右侧快捷播放按钮
  canPlayFavorite: { type: Boolean, default: false },
})

const emit = defineEmits(['search', 'list', 'settings', 'play-favorite', 'dismiss'])
</script>

<template>
  <aside class="aside" @click="emit('dismiss')">
    <button type="button" class="brand" @click="emit('search')">
      <span class="brand-text">Some Music</span>
    </button>
    <nav class="nav" role="toolbar" aria-label="主导航">
      <button
        type="button"
        class="nav-item"
        :class="{ active: activeNav === 'search' }"
        @click="emit('search')"
      >
        <svg class="icon nav-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-compass" /></svg>
        发现音乐
      </button>
      <div class="nav-row">
        <button
          type="button"
          class="nav-item"
          :class="{ active: activeNav === 'favorite' && listTab === 'love' }"
          @click="emit('list', 'love')"
        >
          <svg class="icon nav-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-heart" /></svg>
          我喜欢的音乐
        </button>
        <button
          v-if="canPlayFavorite"
          type="button"
          class="nav-action"
          aria-label="播放我喜欢的音乐"
          title="播放我喜欢的音乐"
          @click="emit('play-favorite')"
        >
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-play-line" /></svg>
        </button>
      </div>
      <button
        type="button"
        class="nav-item"
        :class="{ active: activeNav === 'favorite' && listTab === 'temp' }"
        @click="emit('list', 'temp')"
      >
        <svg class="icon nav-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-clock" /></svg>
        最近播放
      </button>
      <button
        type="button"
        class="nav-item"
        :class="{ active: activeNav === 'favorite' && listTab === 'downloads' }"
        @click="emit('list', 'downloads')"
      >
        <svg class="icon nav-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-download" /></svg>
        下载列表
      </button>
    </nav>
    <!-- 设置固定在侧栏底部：只留图标，与内容导航分开 -->
    <button
      type="button"
      class="nav-item aside-settings"
      :class="{ active: activeNav === 'setting' }"
      aria-label="设置"
      title="设置"
      @click="emit('settings')"
    >
      <svg class="icon nav-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-setting" /></svg>
    </button>
  </aside>
</template>
