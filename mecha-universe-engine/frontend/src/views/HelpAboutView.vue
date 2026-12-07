<template>
  <div class="ha-page">
    <header class="ha-head">
      <h1>帮助 / 关于</h1>
      <p class="ha-sub">字体使用说明 · 版本 BETA 1.0</p>
      <router-link class="ha-back" to="/home">← 返回大厅</router-link>
    </header>

    <section class="ha-card">
      <h2>一、本系统用了哪些字体</h2>
      <p class="ha-note">
        字体分两类：<b>自带字体</b>（打包在 <code>frontend/public/fonts/</code>，随构建一起分发，离线可用）
        与 <b>在线字体</b>（由 <code>frontend/index.html</code> 通过 Google Fonts CDN 引入）。
        所有字体栈都按「拉丁主字体 → 中文回退 → 系统字体」的顺序书写，缺字时自动逐级回退。
      </p>
      <table class="ha-table">
        <thead>
          <tr><th>字体</th><th>来源 / 文件</th><th>用在哪</th><th>缺字回退</th></tr>
        </thead>
        <tbody>
          <tr>
            <td><b>Chrontor</b></td>
            <td>
              自带 · SIL OFL-1.1（Tianhao Zhang / TianType）<br />
              <code>public/fonts/Chrontor.otf</code>（首选）<br />
              <code>public/fonts/Chrontor.ttf</code>（旧浏览器兜底）<br />
              <span class="ha-dim">（设计资料目录下的 <code>Chrontor.otf</code> 为同源设计文件，不与运行时加载）</span>
            </td>
            <td>
              全局默认正文字体（<code>html / body / #app</code>，令牌 <code>--font-chrontor</code>）；<br />
              英文副标 <code>.en-sub</code>；战场 HUD / 标题 / 数字
            </td>
            <td>
              仅覆盖拉丁字母与数字，<b>无中文字形</b> → 回退
              <code>PingFang SC → Microsoft YaHei → Hiragino Sans GB → system-ui</code>
            </td>
          </tr>
          <tr>
            <td><b>Space Grotesk</b></td>
            <td>在线 · Google Fonts（300–900）</td>
            <td>标题与大号数值（<code>--font-headline</code> / <code>--font-space</code>）</td>
            <td><code>Courier New → monospace → sans-serif</code></td>
          </tr>
          <tr>
            <td><b>Space Mono</b></td>
            <td>在线 · Google Fonts（400 / 700）</td>
            <td>等宽标签、编号（<code>--font-mono</code>）</td>
            <td><code>Courier New → monospace</code></td>
          </tr>
          <tr>
            <td><b>Fira Code</b></td>
            <td>在线 · Google Fonts（300–500）</td>
            <td>战场图例 / 日志 / 状态小字（<code>--font-terminal</code>）</td>
            <td><code>Space Mono → Courier New → monospace</code></td>
          </tr>
          <tr>
            <td><b>Noto Sans SC</b></td>
            <td>在线 · Google Fonts（300–900）</td>
            <td>中文正文回退（<code>index.html</code> 的 <code>body</code> 字体栈第二位）</td>
            <td><code>sans-serif</code>（落到系统中文黑体）</td>
          </tr>
          <tr>
            <td><b>Material Symbols Outlined</b></td>
            <td>在线 · Google Fonts（图标字体）</td>
            <td>界面图标（<code>.material-symbols-outlined</code>）</td>
            <td>无字体时显示为纯文本字（如 <code>settings</code>）</td>
          </tr>
          <tr>
            <td><b>Press Start 2P</b></td>
            <td class="ha-warn">声明未加载（<code>.pixel-font</code> 只写了字体栈，CDN 未引入）</td>
            <td>像素风格小标签</td>
            <td>实际渲染为 <code>Courier New → monospace</code></td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="ha-card">
      <h2>二、缺字（豆腐块）怎么办</h2>
      <ul class="ha-list">
        <li>中文显示异常：多为在线字体被拦截或离线。Chrontor 不含中文，中文一律走
          <code>PingFang SC / Microsoft YaHei / Noto Sans SC</code>，属正常回退。</li>
        <li>特殊符号（⚡ ⚠ ◂ ▸ 等）显示为方框：该字符在当前字体栈里不存在，属预期；
          关键信息均配有中文文字，不依赖符号传达。</li>
        <li>离线环境下 Google Fonts 加载失败：界面自动回退到系统字体，功能不受影响。</li>
        <li>字体重量/字距与截图不一致：Chrontor 为几何模块字，字距较宽，属设计特性。</li>
      </ul>
    </section>

    <footer class="ha-foot">
      <span>战术模拟系统 · 字体说明页</span>
      <span class="ha-dim">如字体显示仍有问题，请在「问题反馈」页提交截图。</span>
    </footer>
  </div>
</template>

<script setup>
// M16：字体说明进程序内帮助页。
// 本页为纯静态说明，不依赖任何结算/战斗模块，也不读写战斗状态。
</script>

<style scoped>
.ha-page {
  min-height: 100vh;
  /* 左侧留给 App 的浮动六边形导航（FAB），避免正文被遮 */
  padding: 32px 32px 56px 184px;
  box-sizing: border-box;
  background:
    radial-gradient(1200px 600px at 20% -10%, rgba(54, 197, 240, 0.10), transparent 60%),
    radial-gradient(900px 500px at 100% 0%, rgba(105, 240, 174, 0.08), transparent 55%),
    #061f28;
  color: var(--hud-text, #e6f0ff);
  /* 本页是「字体说明」页，正文用易读字体（Chrontor 的字形会造成误读），
     仅标题保留几何科幻字以贴合全局风格 */
  font-family: 'Space Grotesk', 'Noto Sans SC', system-ui, -apple-system, sans-serif;
  overflow-y: auto;
}
@media (max-width: 1000px) {
  /* 中等宽度：左侧浮动六边形导航仍占位，正文留出半宽 */
  .ha-page { padding-left: 152px; }
}
@media (max-width: 640px) {
  /* 手机：导航可完全收起，正文回到常规边距 */
  .ha-page { padding-left: 24px; padding-right: 16px; }
}
.ha-head {
  max-width: 1040px;
  margin: 0 auto 20px;
  position: relative;
}
.ha-head h1 {
  margin: 0;
  font-size: 26px;
  font-family: 'Space Grotesk', 'Noto Sans SC', system-ui, sans-serif;
  letter-spacing: 3px;
  color: var(--acid-primary, #69f0ae);
  text-shadow: 0 0 18px rgba(105, 240, 174, 0.35);
}
.ha-sub {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--hud-text-dim, rgba(180, 215, 255, 0.62));
  letter-spacing: 1px;
}
.ha-back {
  position: absolute;
  top: 2px;
  right: 0;
  padding: 6px 14px;
  font-size: 12px;
  color: var(--hud-title, #ffb000);
  text-decoration: none;
  border: 1px solid var(--hud-border, rgba(90, 160, 230, 0.4));
  border-radius: var(--hud-radius, 8px);
  background: var(--hud-bg, rgba(8, 51, 68, 0.72));
}
.ha-back:hover {
  border-color: var(--hud-border-strong, rgba(54, 197, 240, 0.6));
}
.ha-card {
  max-width: 1040px;
  margin: 0 auto 18px;
  padding: 18px 20px 22px;
  background: var(--hud-bg-strong, rgba(13, 34, 64, 0.94));
  border: 1px solid var(--hud-border, rgba(90, 160, 230, 0.4));
  border-radius: 10px;
  box-shadow: var(--hud-shadow, 0 4px 24px rgba(0, 0, 0, 0.5));
}
.ha-card h2 {
  margin: 0 0 12px;
  font-size: 16px;
  letter-spacing: 1.5px;
  color: var(--acid-amber, #ffb000);
}
.ha-note {
  margin: 0 0 14px;
  font-size: 13px;
  line-height: 1.8;
  color: var(--hud-text-dim, rgba(180, 215, 255, 0.62));
}
.ha-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  line-height: 1.7;
}
.ha-table th,
.ha-table td {
  padding: 9px 10px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid rgba(90, 160, 230, 0.18);
}
.ha-table th {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 1px;
  color: var(--acid-cyan, #36c5f0);
  background: rgba(54, 197, 240, 0.07);
  white-space: nowrap;
}
.ha-table td:first-child {
  white-space: nowrap;
  color: var(--hud-text, #e6f0ff);
}
.ha-table code {
  padding: 1px 5px;
  font-family: var(--hud-font-mono, 'Fira Code', monospace);
  font-size: 11.5px;
  color: var(--acid-primary-text, #b9f6ca);
  background: rgba(105, 240, 174, 0.08);
  border-radius: 3px;
  word-break: break-all;
}
.ha-dim { color: var(--hud-text-mute, rgba(180, 215, 255, 0.42)); font-size: 11.5px; }
.ha-warn { color: var(--acid-warn, #ffb74d); }
.ha-list {
  margin: 0;
  padding-left: 20px;
  font-size: 13px;
  line-height: 1.9;
  color: var(--hud-text-dim, rgba(180, 215, 255, 0.62));
}
.ha-list code {
  font-family: var(--hud-font-mono, 'Fira Code', monospace);
  color: var(--acid-primary-text, #b9f6ca);
}
.ha-foot {
  max-width: 1040px;
  margin: 6px auto 0;
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 11.5px;
  color: var(--hud-text-mute, rgba(180, 215, 255, 0.42));
}
</style>
