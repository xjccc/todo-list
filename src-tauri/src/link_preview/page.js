(() => {
  "use strict";
  // Only fixed selectors. Never read form values, whole-page text or page-provided scripts.
  const mask = [
    "script, style, noscript, template, iframe, object, canvas, svg",
    "[hidden], [inert], [aria-hidden='true'], .hidden, .d-none, .sr-only, .visually-hidden, [data-private]",
    "details:not([open]), dialog, [aria-modal='true']",
    "form, input, textarea, select, button, output, [contenteditable]:not([contenteditable='false'])",
    "[role='textbox'], [role='dialog'], [role='navigation'], [role='menu'], [role='toolbar'], nav, footer",
  ].join(", ");
  const sensitive = [
    "input[type='password' i], [autocomplete~='current-password' i], [autocomplete~='new-password' i]",
    "[autocomplete~='one-time-code' i], [autocomplete*='cc-' i]",
    "input[name='captcha' i], input[id='captcha' i], input[placeholder*='验证码']",
  ].join(", ");
  const hidden = el => !el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const clean = (value, limit) => Array.from(value.slice(0, limit * 4)
    .replace(/[\u200b\u202a-\u202e\u2066-\u2069\ud800-\udfff\ufeff]/gu, "")
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, " ").trim())
    .slice(0, limit).join("").trim();
  const authTitle = value => clean(value, 360).split(/[|｜\-–—·•]/u)
    .map(part => part.trim())
    .some(part => /^(登录|登陆|请登录|用户登录|扫码登录|账号登录|验证码登录|验证码|短信验证码|身份验证|人机验证|请完成验证)$/u.test(part)
      || /^(sign in|log in|login|captcha|security check|verify you are human|verification code)$/iu.test(part)
      || /安全验证$|^(sign in to |log in to |请先登录)/iu.test(part));
  // Metadata on an authenticated tab is not necessarily public.
  if (authTitle(document.title) || Array.prototype.some.call(document.querySelectorAll(sensitive), el => !hidden(el))) {
    return "null";
  }
  const attr = (name, ...selectors) => {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (!el || el.closest(mask) || (!el.matches("meta, link") && hidden(el))) continue;
      const value = el.getAttribute(name)?.trim();
      if (value && value.length <= 1024) return value;
    }
    return "";
  };
  const meta = (...selectors) => attr("content", ...selectors);

  // Reject subtrees before reading text and bound work on long documents.
  const text = (root, limit, body = false) => {
    const exclude = body ? mask + ", aside, [role='complementary']" : mask;
    if (!root || root.closest(exclude) || hidden(root)) return "";
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return node.nodeType === Node.ELEMENT_NODE && (node.matches(exclude) || hidden(node))
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      },
    });
    let value = "";
    for (let i = 0; i < 4000 && value.length < limit * 2; i++) {
      const node = walker.nextNode();
      if (!node) break;
      if (node.nodeType === Node.TEXT_NODE) {
        value += node.data.slice(0, limit * 2).trim() + " ";
      }
    }
    return clean(value, limit);
  };
  const read = (selector, limit, body = false) => {
    const matches = document.querySelectorAll(selector);
    for (let i = 0; i < Math.min(12, matches.length); i++) {
      const value = text(matches[i], limit, body);
      if (value) return value;
    }
    return "";
  };
  const heading = read("h1", 160);
  const title = clean(meta("head meta[property='og:title' i]", "head meta[name='twitter:title' i]")
    || read("#activity-name, .js-issue-title", 160) || heading || document.title, 160);
  if (authTitle(heading) || authTitle(title)) return "null";

  let content = read("#js_content, .rich_media_content, [itemprop='articleBody'], .docx-page-block, [data-block-type='page']", 3000, true)
    || read("[data-testid='issue-body'], .js-issue-body .comment-body", 3000, true)
    || read("article, [role='article']", 3000, true);
  if (!content) {
    const paragraphs = document.querySelectorAll("main p, [role='main'] p");
    for (let i = 0; i < Math.min(30, paragraphs.length) && content.length < 3000; i++) {
      content += text(paragraphs[i], 3000, true) + " ";
    }
  }

  const assignee = read(".js-issue-assignees .assignee, [data-testid='issue-assignees'] a[data-hovercard-type='user']", 100);
  const author = assignee ? "负责人 " + assignee : meta("head meta[name='author']", "meta[itemprop='author']")
    || read("#js_name, [itemprop='author'], [rel='author'], .gh-header-meta .author", 100);
  const price = meta("head meta[property='product:price:amount']", "head meta[property='og:price:amount']", "[itemprop='price']")
    || read("[itemprop='price']", 60);
  const currency = meta("head meta[property='product:price:currency']", "head meta[property='og:price:currency']", "[itemprop='priceCurrency']");
  return JSON.stringify({
    title,
    description: clean(meta("head meta[property='og:description' i]", "head meta[name='description' i]", "head meta[name='twitter:description' i]"), 360),
    text: clean(content, 3000),
    author: clean(author, 100),
    price: clean(price && currency && !price.includes(currency) ? price + " " + currency : price, 60),
    status: read(".gh-header-meta .State, [data-testid='issue-state'], [data-testid='header-state']", 80),
    icon: attr("href", "head link[rel~='icon']", "head link[rel='apple-touch-icon']"),
    image: meta("head meta[property='og:image']", "head meta[name='twitter:image']", "meta[itemprop='image']")
      || attr("src", "img[itemprop='image']"),
  });
})()
