// Exercise the exact, read-only Chrome expression on offline fixtures.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const expression = readFileSync(new URL("../src-tauri/src/link_preview/page.js", import.meta.url), "utf8");
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined });
try {
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("**/*", route => route.abort());
  const page = await context.newPage();
  async function preview(html) {
    await page.setContent("<!doctype html>" + html);
    await page.evaluate(() => {
      window.changes = [];
      for (const type of ["click", "input", "change", "focusin", "submit"]) {
        document.addEventListener(type, () => window.changes.push(type));
      }
      new MutationObserver(() => window.changes.push("mutation")).observe(document, {
        subtree: true, childList: true, characterData: true, attributes: true,
      });
    });
    const result = await page.evaluate(expression);
    assert.deepEqual(await page.evaluate(() => window.changes), []);
    return JSON.parse(result);
  }

  const news = await preview([
    '<title>新闻</title><meta property="og:title" content="周报 &amp; 计划">',
    '<meta name="description" content="站点"><meta property="og:description" content="重点">',
    '<link rel="shortcut icon" href="/favicon.png"><style>.invisible { display:none }</style>',
    '<div id="js_name">小组</div><article><p>无关内容</p></article>',
    '<section id="js_content"><p>第一段</p><p>第二段</p>',
    '<div hidden>隐藏</div><span class="invisible">隐藏</span><div data-private>隐私</div>',
    '<nav>导航</nav><aside>推荐</aside><script type="application/json">{"secret":1}</script>',
    '<details>折叠</details><span style="opacity:0">透明</span><div aria-hidden="true">隐藏</div>',
    '<form>账号<input value="账号"></form><textarea>草稿</textarea><input value="内容">',
    '<p contenteditable>待发送</p><button>执行</button></section>',
  ].join(""));
  assert.deepEqual(news, {
    title: "周报 & 计划", description: "重点", text: "第一段 第二段", author: "小组",
    price: "", status: "", icon: "/favicon.png", image: "",
  });

  const product = await preview([
    '<meta property="og:image" content="products/a.png"><h1>杯子</h1>',
    '<span itemprop="price">19.90</span><meta itemprop="priceCurrency" content="CNY">',
  ].join(""));
  assert.equal(product.price, "19.90 CNY");
  assert.equal(product.image, "products/a.png");

  const issue = await preview([
    '<h1 class="js-issue-title">修复预览</h1><span data-testid="issue-state">Open</span>',
    '<div data-testid="issue-body">复现步骤</div><article>其他评论</article>',
    '<aside data-testid="issue-assignees"><a data-hovercard-type="user">@reviewer</a></aside>',
  ].join(""));
  assert.equal(issue.author, "负责人 @reviewer");
  assert.equal(issue.status, "Open");
  assert.equal(issue.text, "复现步骤");

  const doc = await preview('<title>文档</title><main><p>无关段落</p><div class="docx-page-block">' +
    "文".repeat(3500) + "</div></main>");
  assert.equal(doc.text, "文".repeat(3000));
  assert.equal((await preview("<title>主页</title><div>个人账号</div>")).text, "");
  assert.equal((await preview("<title>页面</title><main><p>首段</p><p>下一段</p></main>")).text, "首段 下一段");
  const home = await preview([
    "<title>综合门户</title><style>.popup { display:none }</style>",
    '<div role="dialog" class="popup"><h1>登录</h1><input type="password"></div>',
    '<div role="article">公开新闻</div>',
  ].join(""));
  assert.equal(home.title, "综合门户");
  assert.equal(home.text, "公开新闻");
  const description = await preview('<meta name="Description" content="网页简介">');
  assert.equal(description.title, "");
  assert.equal(description.description, "网页简介");
  const article = await preview('<div role="article">正文内容</div>');
  assert.equal(article.title, "");
  assert.equal(article.text, "正文内容");
  const unicode = await preview("<h1>" + "🗓".repeat(161) + "</h1>");
  assert.equal(unicode.title, "🗓".repeat(160));
  for (const login of [
    '<input type="password">', '<input autocomplete="one-time-code">',
    "<title>登录 - 站点</title>", "<title>Sign in to Example</title>",
    "<title>网站安全验证</title>", "<title>验证中心</title><h1>验证码</h1>",
    "<title>账户</title><input autocomplete='section-test one-time-code'>",
    "<title>账户</title><input name=captcha>",
    "<title>账户信息</title><input type=password>",
  ]) {
    assert.equal(await preview(login + "<article>账号内容</article>"), null);
  }
  console.log("Spotlight link page fixtures passed");
} finally {
  await browser.close();
}
