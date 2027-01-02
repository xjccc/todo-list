use super::LinkPreview;
use crate::storage::Result;
use dom_query::{Document, Matcher, Selection};

pub(super) const PAGE: &str = include_str!("page.js");

fn clean(value: &str, limit: usize) -> String {
    let chars = value.chars().filter(|ch| {
        !matches!(
            ch,
            '\u{200b}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'
        )
    });
    let mut space = true;
    chars
        .filter_map(|ch| {
            if ch.is_whitespace() || ch.is_control() {
                if space {
                    return None;
                }
                space = true;
                Some(' ')
            } else {
                space = false;
                Some(ch)
            }
        })
        .take(limit)
        .collect::<String>()
        .trim()
        .to_owned()
}

// Never truncate a URL to a different target. The fetcher validates the resolved URL.
fn candidate(value: &str) -> String {
    let value = value.trim();
    if value.len() > 1024 || value.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return String::new();
    }
    value.to_owned()
}

fn normalize(preview: LinkPreview) -> LinkPreview {
    LinkPreview {
        title: clean(&preview.title, 160),
        description: clean(&preview.description, 360),
        text: clean(&preview.text, 3000),
        author: clean(&preview.author, 100),
        price: clean(&preview.price, 60),
        status: clean(&preview.status, 80),
        icon: candidate(&preview.icon),
        image: candidate(&preview.image),
        via_proxy: None,
    }
}

pub(super) fn from_chrome(raw: &str) -> Result<LinkPreview> {
    if raw.len() > 48 * 1024 {
        return Err("Chrome 返回的页面摘要过长".into());
    }
    if raw.trim() == "null" {
        return Err("页面需要登录或含敏感表单，未读取内容。请在 Chrome 打开目标详情页".into());
    }
    const INVALID: &str = "未能解析 Chrome 返回的页面摘要";
    if !raw.trim_start().starts_with('{') {
        return Err(INVALID.into());
    }
    let preview = serde_json::from_str(raw).map_err(|_| INVALID)?;
    let preview = normalize(preview);
    if !preview.has_content() {
        return Err("没有读取到标题或正文，请确认 Chrome 已加载目标详情页".into());
    }
    Ok(preview)
}

fn hidden_style(style: &str) -> bool {
    let style: String = style.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    let style = style.to_ascii_lowercase();
    style.split(';').any(|rule| {
        matches!(
            rule.trim_end_matches("!important"),
            "display:none"
                | "visibility:hidden"
                | "visibility:collapse"
                | "content-visibility:hidden"
                | "opacity:0"
        )
    })
}

fn auth_title(title: &str) -> bool {
    let title = clean(title, 360).to_ascii_lowercase();
    title
        .split(['|', '-', '–', '—', '·', '•', '｜'])
        .map(str::trim)
        .any(|part| {
            matches!(
                part,
                "登录"
                    | "登陆"
                    | "请登录"
                    | "用户登录"
                    | "扫码登录"
                    | "账号登录"
                    | "验证码登录"
                    | "验证码"
                    | "短信验证码"
                    | "身份验证"
                    | "人机验证"
                    | "请完成验证"
                    | "captcha"
                    | "security check"
                    | "verify you are human"
                    | "verification code"
                    | "sign in"
                    | "log in"
                    | "login"
            ) || part.ends_with("安全验证")
                || part.starts_with("sign in to ")
                || part.starts_with("log in to ")
                || part.starts_with("请先登录")
        })
}

fn first_value(doc: &Document, selectors: &[&str], attribute: Option<&str>) -> String {
    let root = Selection::from(doc.root());
    for selector in selectors {
        let matcher = Matcher::new(selector).expect("invalid fixed preview selector");
        // Skip placeholders without collecting every match on a large page.
        for node in root.select_matcher_iter(&matcher).take(12) {
            let value = match attribute {
                Some(name) => node.attr(name).unwrap_or_default(),
                None => node.formatted_text(),
            };
            if !clean(&value, 1).is_empty() {
                return value.to_string();
            }
        }
    }
    String::new()
}

fn first_text(doc: &Document, selectors: &[&str]) -> String {
    first_value(doc, selectors, None)
}

fn attribute(doc: &Document, selectors: &[&str], name: &str) -> String {
    first_value(doc, selectors, Some(name))
}

// Parse detached HTML only. Scripts, including embedded state and hydration data,
// are deliberately outside the set of sources used to populate a task.
pub(super) fn extract(html: &str) -> Result<LinkPreview> {
    const PROTECTED: &str = "页面含登录、验证或支付表单，未读取内容";
    let doc = Document::from(html);
    doc.select(
        "script, style, noscript, template, iframe, object, canvas, svg,
        [hidden], [inert], [aria-hidden='true'], .hidden, .d-none, .sr-only, .visually-hidden,
        [data-private], details:not([open]), dialog:not([open])",
    )
    .remove();
    for node in doc.select("[style]").iter() {
        if hidden_style(&node.attr_or("style", "")) {
            node.remove();
        }
    }
    let challenge = "[autocomplete~='one-time-code' i], [autocomplete*='cc-' i],
        input[name='captcha' i], input[id='captcha' i], input[placeholder*='验证码']";
    if doc.select_single(challenge).exists() {
        return Err(PROTECTED.into());
    }
    let password = "input[type='password' i], [autocomplete~='current-password' i],
        [autocomplete~='new-password' i]";
    let has_password = doc.select_single(password).exists();
    doc.select(
        "form, input, textarea, select, button, output, [contenteditable]:not([contenteditable='false']),
        dialog, [role='dialog'], [aria-modal='true'], [role='textbox'], [role='navigation'],
        [role='menu'], [role='toolbar'], nav, footer",
    ).remove();
    let meta = |selectors: &[&str]| attribute(&doc, selectors, "content");
    let mut title = meta(&[
        "head meta[property='og:title' i]",
        "head meta[name='twitter:title' i]",
        "head meta[name='title' i]",
        "head meta[itemprop='headline' i]",
        "head meta[itemprop='name' i]",
    ]);
    let head_title = first_text(&doc, &["head title"]);
    if auth_title(&head_title) || auth_title(&title) || auth_title(&first_text(&doc, &["h1"])) {
        return Err(PROTECTED.into());
    }
    let description = meta(&[
        "head meta[property='og:description' i]",
        "head meta[name='description' i]",
        "head meta[name='twitter:description' i]",
        "head meta[itemprop='description' i]",
    ]);
    // Static HTML cannot tell whether a password widget is hidden by a stylesheet.
    // Retain only the anonymous response's head metadata, never any body fields.
    if has_password {
        let fields = normalize(LinkPreview {
            title: if title.is_empty() { head_title } else { title },
            description,
            ..Default::default()
        });
        return fields
            .has_content()
            .then_some(fields)
            .ok_or_else(|| PROTECTED.to_owned());
    }
    if title.is_empty() {
        title = first_text(
            &doc,
            &["#activity-name, .js-issue-title", "h1", "head title"],
        );
        if auth_title(&title) {
            return Err(PROTECTED.into());
        }
    }
    let icon = attribute(
        &doc,
        &[
            "head link[rel~='icon']",
            "head link[rel='apple-touch-icon']",
        ],
        "href",
    );
    let mut image = meta(&[
        "head meta[property='og:image']",
        "head meta[name='twitter:image']",
        "meta[itemprop='image']",
    ]);
    if image.is_empty() {
        image = attribute(&doc, &["img[itemprop='image']"], "src");
    }

    let assignee = first_text(
        &doc,
        &[
            ".js-issue-assignees .assignee, [data-testid='issue-assignees'] a[data-hovercard-type='user']",
        ],
    );
    let mut author = meta(&["head meta[name='author']", "meta[itemprop='author']"]);
    if !assignee.is_empty() {
        author = format!("负责人 {assignee}");
    } else if author.is_empty() {
        author = first_text(
            &doc,
            &["#js_name, [itemprop='author'], [rel='author'], .gh-header-meta .author"],
        );
    }
    let status = first_text(
        &doc,
        &[".gh-header-meta .State, [data-testid='issue-state'], [data-testid='header-state']"],
    );
    let price = product_price(&doc);
    let text = page_text(&doc);
    let preview = normalize(LinkPreview {
        title,
        description,
        text,
        author,
        price,
        status,
        icon,
        image,
        via_proxy: None,
    });
    if !preview.has_content() {
        return Err("没有可读的静态内容。可打开网页，加载后从 Chrome 读取".into());
    }
    Ok(preview)
}

fn product_price(doc: &Document) -> String {
    let meta = |selectors: &[&str]| attribute(doc, selectors, "content");
    let mut price = meta(&[
        "head meta[property='product:price:amount']",
        "head meta[property='og:price:amount']",
        "[itemprop='price']",
    ]);
    if price.is_empty() {
        price = first_text(doc, &["[itemprop='price']"]);
    }
    let currency = meta(&[
        "head meta[property='product:price:currency']",
        "head meta[property='og:price:currency']",
        "[itemprop='priceCurrency']",
    ]);
    if !price.is_empty() && !currency.is_empty() && !price.contains(&currency) {
        price = format!("{price} {currency}");
    }

    price
}

fn page_text(doc: &Document) -> String {
    // Sidebar assignees are useful for issues but unrelated to the body.
    doc.select("aside, [role='complementary']").remove();
    let mut text = first_text(
        doc,
        &[
            "#js_content, .rich_media_content, [itemprop='articleBody'], .docx-page-block, [data-block-type='page']",
            "[data-testid='issue-body'], .js-issue-body .comment-body",
            "article, [role='article']",
        ],
    );
    if text.is_empty() {
        text = doc
            .select("main p, [role='main'] p, body > p")
            .iter()
            .take(30)
            .map(|p| p.formatted_text().to_string())
            .collect::<Vec<_>>()
            .join(" ");
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_page(html: &str) -> LinkPreview {
        extract(html).unwrap()
    }

    #[test]
    fn an_empty_script_shell_is_not_an_authentication_error() {
        let empty = extract("<div id='root'></div><script>document.title = 'loaded'</script>");
        assert!(empty.err().unwrap().contains("没有可读的静态内容"));
    }

    #[test]
    fn skips_empty_metadata_and_headings_without_using_hidden_or_script_content() {
        let page = parse_page(
            r#"<meta property="og:title" content="&#x200b;">
            <meta property="og:title" content="公开标题">
            <meta name="description" content=" ">
            <meta name="description" content="公开摘要">
            <title>备用标题</title>"#,
        );
        assert_eq!(page.title, "公开标题");
        assert_eq!(page.description, "公开摘要");
        let fallback =
            parse_page("<meta property='og:title' content='&#xfeff;'><title>网站首页</title>");
        assert_eq!(fallback.title, "网站首页");
        let heading = parse_page(
            "<h1>&#x200b;</h1><h1 hidden>隐藏</h1><h1>今日公告</h1><script>ignored()</script>",
        );
        assert_eq!(heading.title, "今日公告");
        let login = extract("<h1></h1><h1>登录</h1><article>私密信息</article>");
        assert!(login.err().unwrap().contains("验证"));
    }

    #[test]
    fn reads_article_metadata_without_scripts_hidden_text_or_forms() {
        let page = parse_page(
            r#"
            <title>站点</title>
            <meta name=description content="旧摘要">
            <meta content="研发 &amp; 测试" property="og:title">
            <meta property="og:description" content="本周&#x8FDB;展">
            <link rel="shortcut icon" href="/favicon.png">
            <a id=js_name>小组</a>
            <aside>无关导航</aside>
            <div id=js_content>
              <p>正文一</p><p>正文二</p>
              <script>throw '脚本'</script><style>样式</style>
              <span style="Display : none !important">隐藏</span>
              <span style="opacity:0">隐藏</span><details>折叠</details><template>模板</template><div aria-hidden=true>隐藏</div>
              <form>账号<input value="账号"></form><textarea>输入内容</textarea>
              <div contenteditable>草稿</div><aside>推荐</aside>
            </div>
        "#,
        );
        assert_eq!(page.title, "研发 & 测试");
        assert_eq!(page.description, "本周进展");
        assert_eq!(page.author, "小组");
        assert_eq!(page.icon, "/favicon.png");
        assert_eq!(page.text, "正文一 正文二");
        assert!(page.price.is_empty() && page.status.is_empty());
    }

    #[test]
    fn supports_plain_homepages_without_inventing_a_task_or_status() {
        let page = parse_page(
            "<title>网站首页</title><main><form><label>搜索</label><input></form></main>",
        );
        assert_eq!(page.title, "网站首页");
        assert!(page.text.is_empty() && page.status.is_empty() && page.author.is_empty());
    }

    #[test]
    fn opaque_login_widget_keeps_only_public_head_fields() {
        let page = parse_page(
            r#"<title>综合门户</title><meta name="Description" content="今日新闻">
            <style>.popup { display: none }</style>
            <div class="popup" role="dialog"><h1>登录</h1><input type="password"></div>
            <article>个人信息</article><a id=js_name>账号</a>
            <span itemprop=price>123</span><img itemprop=image src="/private">"#,
        );
        assert_eq!(page.title, "综合门户");
        assert_eq!(page.description, "今日新闻");
        assert!(page.text.is_empty() && page.author.is_empty());
        assert!(page.price.is_empty() && page.image.is_empty());

        let form = parse_page(
            "<title>门户</title><form><h1>登录</h1><input type=password></form><article>私密</article>",
        );
        assert_eq!(form.title, "门户");
        assert!(form.text.is_empty());

        let hidden = parse_page(
            "<title>新闻首页</title><form hidden><input type=password></form><article>公开新闻</article>",
        );
        assert_eq!(hidden.title, "新闻首页");
        assert_eq!(hidden.text, "公开新闻");
    }

    #[test]
    fn keeps_description_or_body_without_fabricating_a_title() {
        let description = parse_page("<meta name=description content='网页简介'>");
        assert_eq!(description.description, "网页简介");
        assert!(description.title.is_empty());
        let article = parse_page("<div role=article>正文内容</div>");
        assert_eq!(article.text, "正文内容");
        assert!(article.title.is_empty());
        for page in [description, article] {
            let chrome = from_chrome(&serde_json::to_string(&page).unwrap()).unwrap();
            assert!(chrome.title.is_empty());
            assert!(!chrome.text.is_empty() || !chrome.description.is_empty());
        }
    }

    #[test]
    fn network_metadata_without_title_element_and_untrusted_route() {
        let metadata = parse_page(
            r#"<meta itemprop="headline" content="今日简报">
            <meta itemprop="description" content="摘要">
            <script>document.title = '忽略脚本'</script>"#,
        );
        assert_eq!(metadata.title, "今日简报");
        assert_eq!(metadata.description, "摘要");
        let page = from_chrome(r#"{"title":"页面","viaProxy":true}"#).unwrap();
        assert!(page.via_proxy.is_none());
    }

    #[test]
    fn reads_only_declared_product_and_issue_fields() {
        let product = parse_page(
            r#"
            <meta property="og:image" content="images/one.png">
            <meta property="product:price:amount" content="19.90">
            <meta property="product:price:currency" content="CNY">
            <h1>杯子</h1>
        "#,
        );
        assert_eq!(product.title, "杯子");
        assert_eq!(product.price, "19.90 CNY");
        assert_eq!(product.image, "images/one.png");
        let issue = parse_page(
            r#"
            <h1 class="js-issue-title">修复预览</h1>
            <div class="gh-header-meta"><span class="State">Open</span></div>
            <div data-testid="issue-body">复现步骤</div>
            <aside class="js-issue-assignees"><a class="assignee">@reviewer</a></aside>
            <article>其他评论</article>
        "#,
        );
        assert_eq!(issue.status, "Open");
        assert_eq!(issue.author, "负责人 @reviewer");
        assert_eq!(issue.text, "复现步骤");
    }

    #[test]
    fn skips_authentication_content_and_rejects_invalid_chrome_results() {
        for login in [
            "<title>Sign in - Site</title>",
            "<title>Sign in to Example</title>",
            "<title>网站安全验证</title><meta name=description content='验证信息'>",
            "<title>验证中心</title><h1>验证码</h1><input type=password>",
            "<title>账户</title><input autocomplete='section-test one-time-code'>",
            "<title>账户</title><input name=captcha>",
            "<input type=password>",
            "<input autocomplete=one-time-code>",
        ] {
            let error = super::extract(&format!("{login}<article>不应被收集</article>"))
                .err()
                .unwrap();
            assert!(error.contains("验证"), "{login}");
        }
        assert!(from_chrome("null").err().unwrap().contains("登录"));
        for raw in [
            "{}",
            "not JSON",
            r#"{"text":1}"#,
            r#"{"title":"  "}"#,
            r#"["unexpected array"]"#,
        ] {
            assert!(from_chrome(raw).is_err());
        }
        assert!(from_chrome(&"x".repeat(49 * 1024)).is_err());
    }

    #[test]
    fn normalizes_both_paths_without_splitting_characters_or_truncating_urls() {
        let long = "🗓".repeat(3200);
        let raw = serde_json::json!({
            "title": "🗓".repeat(180), "text": long, "author": "🗓".repeat(120), "icon": long,
            "description": " A\n \u{202e}B ", "image": "/some image.jpg"
        });
        let page = from_chrome(&raw.to_string()).unwrap();
        assert_eq!(page.title.chars().count(), 160);
        assert_eq!(page.author.chars().count(), 100);
        assert_eq!(page.description, "A B");
        assert_eq!(page.text.chars().count(), 3000);
        assert!(page.icon.is_empty() && page.image.is_empty());
        assert_eq!(
            parse_page(&format!("<main><p>{long}</p></main>")).text,
            page.text
        );
    }
}
