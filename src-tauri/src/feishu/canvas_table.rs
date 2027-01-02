//! Verify both representations of a complete embedded Feishu sheet before planning any edits.
use crate::{
    feishu::{clean, fingerprint},
    storage::Result,
};
use dom_query::Document;
use serde::Deserialize;
use serde_json::json;
use std::{borrow::Cow, collections::BTreeMap};

#[derive(Debug, Clone, PartialEq)]
pub(super) enum CellFormat {
    Text,
    Dropdown(Vec<String>),
    Date,
}

#[derive(PartialEq, Debug)]
pub(super) struct Table {
    pub cells: Vec<Vec<String>>,
    pub widths: Vec<u32>,
    pub heights: Vec<u32>,
    pub formats: Vec<Vec<CellFormat>>,
    pub writable: Vec<Vec<bool>>,
    pub structure: String,
}

pub(super) fn parse(
    tsv: &str,
    html: &str,
    headers: &[String],
    sections: &[String],
) -> Result<Table> {
    let cells = read_tsv(tsv, headers, sections)
        .ok_or("飞书画布表头、分区或单元格内容不符，请核对完整表格")?;
    read_html(html, cells).ok_or_else(|| "无法核实飞书画布的完整结构或逐格内容，请核对原表".into())
}

fn plain(text: &str) -> bool {
    clean(text, 1000) && !text.starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠'])
}

// Keep the copied rectangle in physical order for geometry and readback.
// Equal width and a distinct match per rule field leave no unclaimed columns.
pub(super) fn columns(head: &[String], headers: &[String]) -> Option<Vec<usize>> {
    if headers.is_empty() || head.len() != headers.len() + 1 || !head[0].is_empty() {
        return None;
    }
    let mut columns = Vec::with_capacity(headers.len());
    for name in headers {
        let col = head.iter().position(|label| label == name)?;
        if col == 0 || columns.contains(&col) {
            return None;
        }
        columns.push(col);
    }
    Some(columns)
}

fn read_tsv(tsv: &str, headers: &[String], sections: &[String]) -> Option<Vec<Vec<String>>> {
    if tsv.len() > 2 * 1024 * 1024
        || tsv.ends_with('\n')
        || !(1..=12).contains(&headers.len())
        || !(1..=8).contains(&sections.len())
        || [headers, sections].iter().any(|names| {
            names
                .iter()
                .enumerate()
                .any(|(i, name)| !clean(name, 40) || names[..i].contains(name))
        })
    {
        return None;
    }
    let width = headers.len() + 1;
    let mut rows = Vec::new();
    for line in tsv.lines() {
        let row: Vec<_> = line.split('\t').take(width + 1).collect();
        if rows.len() == 40 || row.len() != width || row.iter().any(|s| !s.is_empty() && !plain(s))
        {
            return None;
        }
        rows.push(row.into_iter().map(str::to_owned).collect::<Vec<_>>());
    }
    let (head, data) = rows.split_first()?;
    columns(head, headers)?;
    if data.first()?[0].is_empty()
        || data.iter().any(|row| row[1..] == head[1..])
        || data
            .iter()
            .map(|row| &row[0])
            .filter(|s| !s.is_empty())
            .ne(sections)
    {
        return None;
    }
    Some(rows)
}

// The only permitted stylesheet is the fixed prelude emitted with the fragment.
const FRAGMENT_START: &str = concat!(
    "<meta charset='utf-8'><!--StartFragment-->",
    r#"<meta http-equiv="Content-Type" content="text/html; charset=utf-8"></meta>"#,
    "<style><!--br {mso-data-placement:same-cell;}--> td {white-space:nowrap;",
    "border:0.5pt solid #dee0e3;font-size:10pt;font-style:normal;font-weight:normal;",
    "vertical-align:middle;word-break:normal;word-wrap:normal;}</style>",
);

type Attrs<'a> = BTreeMap<&'a str, &'a str>;

// HTML tree builders repair missing end tags, discard duplicate attributes and
// move stray content out of tables. Consume the export grammar literally first.
struct Export<'a>(&'a str);

impl<'a> Export<'a> {
    fn expect(&mut self, token: &str) -> Option<()> {
        self.0 = self.0.trim_ascii_start().strip_prefix(token)?;
        Some(())
    }

    fn open(&mut self, tag: &str) -> Option<Attrs<'a>> {
        self.expect(tag)?;
        let (mut rest, tail) = self.0.split_once('>')?;
        let mut attrs = Attrs::new();
        while !rest.is_empty() {
            let fields = rest.trim_ascii_start();
            if fields.is_empty() {
                break;
            }
            // The root has six attributes, all other accepted tags have fewer.
            if attrs.len() >= 6 {
                return None;
            }
            let (name, value) = fields.split_once("=\"")?;
            let (value, next) = value.split_once('"')?;
            if fields.len() == rest.len()
                || name.is_empty()
                || !name.bytes().all(|c| c.is_ascii_lowercase() || c == b'-')
                || value.contains('<')
                || value.chars().any(char::is_control)
                || attrs.insert(name, value).is_some()
            {
                return None;
            }
            rest = next;
        }
        self.0 = tail;
        Some(attrs)
    }

    fn dimension(&mut self, tag: &str, key: &str) -> Option<u32> {
        let attrs = self.open(tag)?;
        let value = attrs.get(key)?;
        if attrs.len() != 1 || !value.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        value.parse().ok().filter(|n| (1..=4096).contains(n))
    }

    fn cell(&mut self, row: usize, expected: &str) -> Option<(Attrs<'a>, CellFormat)> {
        let mut attrs = self.open("<td")?;
        let serial = attrs.remove("data-sheet-value");
        let mut format = CellFormat::Text;
        for (&name, &value) in &attrs {
            if name == "style" && valid_style(value) {
                continue;
            }
            // A cell cannot carry both a date formatter and a dropdown.
            if format != CellFormat::Text {
                return None;
            }
            format = match (name, value) {
                ("data-formatter", "yyyy/MM/dd") => CellFormat::Date,
                ("data-data-validation", _) if row > 0 => CellFormat::Dropdown(dropdown(value)?),
                _ => return None,
            };
        }
        // A newly filled Feishu date exports its integer day as well as
        // the visible string. Only discard the redundant value after both
        // formats have proved the same calendar day.
        if let Some(raw) = serial {
            if row == 0 || format != CellFormat::Date {
                return None;
            }
            let day = crate::feishu::grid::date(expected)?;
            let epoch = time::Date::from_calendar_date(1899, time::Month::December, 30).ok()?;
            if raw != (day - epoch).whole_days().to_string() {
                return None;
            }
        }
        let (text, rest) = self.0.split_once('<')?;
        self.0 = rest.strip_prefix("/td>")?;
        (decode(text) == expected).then_some((attrs, format))
    }
}

// Both callers have already excluded '<'. Decode character references once,
// without trimming, concatenating descendants or interpreting an empty tag as a cell.
fn decode(text: &str) -> Cow<'_, str> {
    if !text.contains('&') {
        return Cow::Borrowed(text);
    }
    let html = format!("<p>{text}</p>");
    Cow::Owned(Document::from(html.as_str()).select("p").text().to_string())
}

fn valid_style(style: &str) -> bool {
    style
        .strip_suffix(';')
        .unwrap_or(style)
        .split(';')
        .all(|rule| {
            let Some((name, value)) = rule.split_once(':') else {
                return false;
            };
            match (name.trim(), value.trim()) {
                ("color" | "background-color", rgb) => {
                    let Some(rgb) = rgb.strip_prefix("rgb(").and_then(|v| v.strip_suffix(')'))
                    else {
                        return false;
                    };
                    rgb.split(',').count() == 3
                        && rgb.split(',').all(|v| v.trim().parse::<u8>().is_ok())
                }
                ("font-weight", "bold")
                | ("text-align", "center")
                | ("vertical-align", "top")
                | ("word-wrap" | "word-break", "break-word")
                | ("white-space", "pre-wrap") => true,
                _ => false,
            }
        })
}

fn dropdown(value: &str) -> Option<Vec<String>> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Validation {
        #[serde(rename = "type")]
        kind: String,
        formulas: Vec<String>,
        options: serde_json::Value,
    }
    // Serde also accepts a positional array for a struct. Only the named
    // validation object is part of the sheet export.
    let decoded = decode(value);
    if !decoded.trim_ascii_start().starts_with('{') {
        return None;
    }
    let list = serde_json::from_str::<Validation>(&decoded).ok()?;
    (list.kind == "list"
        && list.options.is_object()
        && !list.formulas.is_empty()
        && list.formulas.iter().all(|s| plain(s)))
    .then_some(list.formulas)
}

fn read_html(html: &str, cells: Vec<Vec<String>>) -> Option<Table> {
    if html.len() > 4 * 1024 * 1024 || html.contains('\0') {
        return None;
    }
    let mut source = Export(html);
    let framed = html.trim_ascii_start().starts_with("<meta");
    if framed {
        source.expect(FRAGMENT_START)?;
    }
    let mut root = source.open("<byte-sheet-html-origin")?;
    let id = root.remove("data-id")?;
    if id.is_empty()
        || !id.bytes().all(|c| c.is_ascii_digit())
        || root
            != Attrs::from([
                ("data-version", "4"),
                ("data-is-embed", "true"),
                ("data-grid-line-hidden", "false"),
                ("data-lark-html-role", "root"),
                ("data-copy-type", "col"),
            ])
        || source.open("<table")? != Attrs::from([("style", "border-collapse: collapse;")])
    {
        return None;
    }
    source.expect("<colgroup>")?;
    let widths = (0..cells[0].len())
        .map(|_| source.dimension("<col", "width"))
        .collect::<Option<Vec<_>>>()?;
    source.expect("</colgroup>")?;
    source.expect("<tbody>")?;
    let mut heights = Vec::new();
    let mut formats = Vec::new();
    let mut writable = Vec::new();
    let mut attributes = Vec::new();
    for (i, row) in cells.iter().enumerate() {
        heights.push(source.dimension("<tr", "height")?);
        let mut row_formats = Vec::with_capacity(row.len());
        let mut flags = Vec::with_capacity(row.len());
        for (j, value) in row.iter().enumerate() {
            let (attrs, format) = source.cell(i, value)?;
            // Only ordinary data cells permit free text. Occupancy is checked by the planner.
            flags.push(i != 0 && j != 0 && format == CellFormat::Text);
            row_formats.push(format);
            attributes.push(attrs);
        }
        source.expect("</tr>")?;
        formats.push(row_formats);
        writable.push(flags);
    }
    source.expect("</tbody>")?;
    source.expect("</table>")?;
    source.expect("</byte-sheet-html-origin>")?;
    if framed {
        source.expect("<!--EndFragment-->")?;
    }
    if !source.0.trim_ascii().is_empty() {
        return None;
    }

    // All other accepted tags/attributes are constant. Keep validation options
    // and formatting bound to their coordinates, independent of text and copy ID.
    let structure = fingerprint(json!([framed, widths, heights, attributes]));
    Some(Table {
        cells,
        widths,
        heights,
        formats,
        writable,
        structure,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use CellFormat::{Date, Dropdown, Text};

    const ROOT: &str = r#"<byte-sheet-html-origin data-id="1700000000000" data-version="4" data-is-embed="true" data-grid-line-hidden="false" data-lark-html-role="root" data-copy-type="col"><table style="border-collapse: collapse;" ><colgroup>"#;
    const END: &str = "</tbody></table></byte-sheet-html-origin>";
    const BLANK: &str = r#"<td style="color:rgb(0, 0, 0);"></td>"#;
    const LIST: &str = r#"<td data-data-validation="{&quot;type&quot;:&quot;list&quot;,&quot;formulas&quot;:[&quot;需求中&quot;,&quot;已完成&quot;],&quot;options&quot;:{&quot;multipleValues&quot;:false}}" style="color:rgb(0, 0, 0);"></td>"#;
    const DATE: &str = r#"<td data-formatter="yyyy/MM/dd" style="color:rgb(0, 0, 0);"></td>"#;
    const TSV: &str = concat!(
        "\t项目\t阶段\t内容\t日期\n",
        "分区甲\t\t\t\t\n\t\t\t\t\n\t\t\t\t\n\t\t\t\t\n\t\t\t\t\n",
        "分区乙\t\t\t\t\n\t\t\t\t\n\t\t\t\t\n\t\t\t\t\n\t\t\t\t",
    );

    fn export() -> String {
        export_in_order(["项目", "阶段", "内容", "日期"])
    }

    fn export_in_order(order: [&str; 4]) -> String {
        let mut html = [
            r#"<meta charset='utf-8'><!--StartFragment--><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></meta><style><!--br {mso-data-placement:same-cell;}--> td {white-space:nowrap;border:0.5pt solid #dee0e3;font-size:10pt;font-style:normal;font-weight:normal;vertical-align:middle;word-break:normal;word-wrap:normal;}</style>"#,
            ROOT,
            r#"<col width="72"><col width="143"><col width="105"><col width="256"><col width="147"></colgroup><tbody><tr height="27">"#,
        ].concat();
        for title in std::iter::once("").chain(order) {
            let align = if title.is_empty() {
                ""
            } else {
                "text-align:center;"
            };
            // Formatting a whole date column also tags its plain-text header.
            let format = if title == "日期" {
                r#" data-formatter="yyyy/MM/dd""#
            } else {
                ""
            };
            html.push_str(&format!(r#"<td{format} style="background-color:rgb(240, 251, 239);color:rgb(0, 0, 0);font-weight:bold;{align}vertical-align:top;word-wrap:break-word;word-break:break-word;white-space:pre-wrap;">{title}</td>"#));
        }
        html.push_str("</tr>");
        for i in 0..10 {
            let section = match i {
                0 => "分区甲",
                5 => "分区乙",
                _ => "",
            };
            html.push_str(&format!(
                r#"<tr height="32"><td style="color:rgb(0, 0, 0);">{section}</td>"#
            ));
            for title in order {
                html.push_str(match title {
                    "阶段" if i < 8 => LIST,
                    "日期" => DATE,
                    _ => BLANK,
                });
            }
            html.push_str("</tr>");
        }
        html.push_str(END);
        html.push_str("<!--EndFragment-->");
        html
    }

    fn sample(tsv: &str, html: &str) -> Result<Table> {
        parse(
            tsv,
            html,
            &["项目", "阶段", "内容", "日期"].map(String::from),
            &["分区甲", "分区乙"].map(String::from),
        )
    }

    #[test]
    fn complete_fragment_keeps_the_exact_rectangle_and_per_cell_permissions() {
        let html = export();
        let table = sample(TSV, &html).unwrap();
        assert_eq!(table.widths, [72, 143, 105, 256, 147]);
        assert_eq!(table.heights, [vec![27], vec![32; 10]].concat());
        assert_eq!(table.cells.len(), 11);
        assert_eq!(table.cells[0], ["", "项目", "阶段", "内容", "日期"]);
        assert_eq!(table.cells[6], ["分区乙", "", "", "", ""]);
        assert_eq!(table.cells[10], ["", "", "", "", ""]);
        assert_eq!(table.formats.len(), table.cells.len());
        assert_eq!(table.formats[0], [Text, Text, Text, Text, Date]);
        assert_eq!(table.writable[0], [false; 5]);
        for i in 1..=10 {
            let stage = if i <= 8 {
                Dropdown(vec!["需求中".into(), "已完成".into()])
            } else {
                Text
            };
            assert_eq!(table.formats[i], [Text, Text, stage, Text, Date]);
            assert_eq!(table.writable[i], [false, true, i > 8, true, false]);
        }
        let copied = html.replace("1700000000000", "1700000000001");
        assert_eq!(sample(TSV, &copied).unwrap(), table);
        let typed = copied.replacen(BLANK, &BLANK.replace("</td>", "例&amp;子&lt;1&gt;</td>"), 1);
        let updated = TSV.replace("分区甲\t", "分区甲\t例&子<1>");
        assert!(sample(TSV, &typed).is_err());
        assert!(sample(&updated, &html).is_err());
        let after = sample(&updated, &typed).unwrap();
        assert_eq!(after.cells[1][1], "例&子<1>");
        assert_eq!(after.structure, table.structure);
        assert_eq!(after.formats, table.formats);
        assert_eq!(after.writable, table.writable);
        let rich = typed.replace("例&amp;子", "<span>例&amp;子</span>");
        let annotated = typed.replace(
            r#"<td style="color:rgb(0, 0, 0);">例"#,
            r#"<td data-value-type="text" style="color:rgb(0, 0, 0);">例"#,
        );
        assert!(sample(&updated, &rich).is_err());
        assert!(sample(&updated, &annotated).is_err());
        for text in [
            "例&子",
            "分区甲",
            "需求中",
            "multipleValues",
            "1700000000000",
        ] {
            assert!(!after.structure.contains(text));
        }
    }

    #[test]
    fn formatted_values_keep_their_local_options_and_structure_on_readback() {
        let first = LIST.replace("需求中", "需求&amp;设计");
        let html = export().replacen(LIST, &first, 1);
        let mut expected = sample(TSV, &html).unwrap();
        assert_eq!(
            expected.formats[1][2],
            Dropdown(vec!["需求&设计".into(), "已完成".into()])
        );
        assert_ne!(expected.formats[1][2], expected.formats[2][2]);
        let filled = html
            .replacen(&first, &first.replace("</td>", "需求&amp;设计</td>"), 1)
            .replacen(DATE, &DATE.replace("</td>", "2027/01/03</td>"), 1);
        let tsv = TSV.replacen("分区甲\t\t\t\t", "分区甲\t\t需求&设计\t\t2027/01/03", 1);
        expected.cells[1][2] = "需求&设计".into();
        expected.cells[1][4] = "2027/01/03".into();
        assert!(sample(TSV, &filled).is_err());
        assert_eq!(sample(&tsv, &filled).unwrap(), expected);
    }

    #[test]
    fn date_serial_must_match_the_readback_and_not_change_structure() {
        let html = export();
        let date = DATE
            .replace("<td ", r#"<td data-sheet-value="46387" "#)
            .replace("</td>", "2026/12/31</td>");
        let tsv = TSV.replacen("分区甲\t\t\t\t", "分区甲\t\t\t\t2026/12/31", 1);
        let updated = html.replacen(DATE, &date, 1);
        assert_eq!(
            sample(&tsv, &updated).unwrap().structure,
            sample(TSV, &html).unwrap().structure
        );
        for value in ["46386", "46387.5", "=46387", "00046387"] {
            assert!(sample(&tsv, &updated.replace("46387", value)).is_err());
        }
        assert!(
            sample(
                TSV,
                &html.replacen(BLANK, r#"<td data-sheet-value="46387"></td>"#, 1)
            )
            .is_err()
        );
    }

    #[test]
    fn reordered_export_keeps_physical_cells_styles_and_permissions() {
        let order = ["日期", "内容", "阶段", "项目"];
        let tsv = TSV.replace("项目\t阶段\t内容\t日期", &order.join("\t"));
        let html = export_in_order(order);
        let table = sample(&tsv, &html).unwrap();
        assert_eq!(table.cells[0][1..], order);
        assert_eq!(table.widths, [72, 143, 105, 256, 147]);
        let stage = Dropdown(vec!["需求中".into(), "已完成".into()]);
        assert_eq!(table.formats[1], [Text, Date, Text, stage, Text]);
        assert_eq!(table.formats[9], [Text, Date, Text, Text, Text]);
        assert_eq!(table.writable[0], [false; 5]);
        assert_eq!(table.writable[1], [false, false, true, false, true]);
        assert_eq!(table.writable[9], [false, false, true, true, true]);
        assert!(sample(&tsv, &export()).is_err());
        for attr in [LIST, DATE] {
            let changed = sample(&tsv, &html.replacen(BLANK, attr, 1)).unwrap();
            assert!(!changed.writable[1][2]);
            assert_ne!(changed.structure, table.structure);
        }
    }

    #[test]
    fn header_must_be_a_bijection_and_only_the_physical_header_is_a_sentinel() {
        let headers = ["项目", "阶段", "内容", "日期"].map(String::from);
        let sections = ["分区甲", "分区乙"].map(String::from);
        let read = |text: &str| read_tsv(text, &headers, &sections);
        let head = "\t日期\t内容\t阶段\t项目";
        let tsv = TSV.replace("\t项目\t阶段\t内容\t日期", head);
        assert!(read(&tsv).is_some());
        assert!(read(&format!("{tsv}\n{head}")).is_none());
        assert!(read(&format!("{tsv}\n\t项目\t阶段\t内容\t日期")).is_some());
        for invalid in [
            "\t日期\t内容\t阶段",
            "\t日期\t内容\t阶段\t",
            "\t日期\t内容\t阶段\t阶段",
            "\t日期\t内容\t阶段\t项目名",
            "\t日期\t内容\t阶段\t项目\t新增",
            "项目\t日期\t内容\t阶段\t",
        ] {
            assert!(read(&tsv.replace(head, invalid)).is_none(), "{invalid}");
        }
    }

    #[test]
    fn structural_changes_include_dropdown_options_styles_and_geometry() {
        let html = export();
        let before = sample(TSV, &html).unwrap();
        for (old, new) in [
            ("需求中", "待确认"),
            ("multipleValues&quot;:false", "multipleValues&quot;:true"),
            ("rgb(240, 251, 239)", "rgb(240, 251, 238)"),
            (r#"width="72""#, r#"width="73""#),
            (r#"height="27""#, r#"height="28""#),
            (LIST, BLANK),
            (DATE, BLANK),
        ] {
            let after = sample(TSV, &html.replacen(old, new, 1)).unwrap();
            assert_ne!(before.structure, after.structure, "{old}");
        }
    }

    #[test]
    fn reject_mixed_or_unsupported_cell_formats() {
        let html = export();
        let validation = LIST
            .strip_prefix("<td ")
            .unwrap()
            .split_once(" style=")
            .unwrap()
            .0;
        let header = html.replacen("<td ", &format!("<td {validation} "), 1);
        assert!(sample(TSV, &header).is_err());
        for invalid in [
            LIST.replace("<td ", r#"<td data-formatter="yyyy/MM/dd" "#),
            LIST.replace(" style=", r#" data-formatter="yyyy/MM/dd" style="#),
            LIST.replace("<td ", &format!("<td {validation} ")),
            LIST.replace("需求中", "&#61;A1"),
            LIST.replace("已完成", ""),
            LIST.replace("[&quot;需求中&quot;,&quot;已完成&quot;]", "[]"),
            LIST.replace("&quot;已完成&quot;", "42"),
            LIST.replace("{&quot;multipleValues&quot;:false}", "null"),
            LIST.replace(
                validation,
                r#"data-data-validation="[&quot;list&quot;,[&quot;已完成&quot;],{}]""#,
            ),
            DATE.replace("yyyy/MM/dd", "yyyy-MM-dd"),
            DATE.replace("<td ", r#"<td data-formula="TODAY()" "#),
            DATE.replace("<td ", r#"<td colspan="2" "#),
            DATE.replace("</td>", "<span></span></td>"),
        ] {
            assert!(
                sample(TSV, &html.replacen(LIST, &invalid, 1)).is_err(),
                "{invalid}"
            );
        }
    }

    #[test]
    fn reject_unexpected_markup_metadata_and_partial_copies() {
        let html = export();
        for (old, new) in [
            ("<!--StartFragment-->", ""),
            ("<!--EndFragment-->", ""),
            ("word-wrap:normal;", "display:none;"),
            (r#"data-version="4""#, r#"data-version="5""#),
            (r#"data-is-embed="true""#, r#"data-is-embed="false""#),
            (r#"data-copy-type="col""#, r#"data-copy-type="row""#),
            (r#"data-id="1700000000000""#, r#"data-id="1" data-id="2""#),
            (r#"<col width="105">"#, ""),
            (r#"height="27""#, r#"height="0""#),
            (r#"width="72""#, r#"width="72px""#),
            ("<tbody>", "<tbody>unexpected"),
            ("</tr>", ""),
            ("</td>", ""),
            (BLANK, ""),
            (BLANK, "<td></td><td></td>"),
            (BLANK, r#"<td rowspan="2"></td>"#),
            (BLANK, r#"<td colspan="2"></td>"#),
            (BLANK, r#"<td data-formula="1+1"></td>"#),
            (BLANK, r#"<td data-value="0"></td>"#),
            (BLANK, r#"<td style="display:none;"></td>"#),
            (BLANK, "<td><span></span></td>"),
            (BLANK, "<td><!--empty--></td>"),
            (BLANK, "<td><table></table></td>"),
            ("yyyy/MM/dd", "unknown"),
            ("&quot;list&quot;", "&quot;formula&quot;"),
            ("需求中", "=A1"),
            ("&quot;options&quot;", "&quot;unknown&quot;"),
            (END, ""),
        ] {
            assert!(
                sample(TSV, &html.replacen(old, new, 1)).is_err(),
                "{old} -> {new}"
            );
        }
        assert!(sample(TSV, &html.repeat(2)).is_err());
    }

    #[test]
    fn reject_wrong_layout_and_unsafe_text_even_if_the_two_formats_match() {
        let html = export();
        assert!(
            parse(
                TSV,
                &html,
                &["项目", "阶段", "内容", "日期"].map(String::from),
                &["分区乙", "分区甲"].map(String::from),
            )
            .is_err()
        );
        for (old, new) in [
            ("项目", "其他"),
            ("分区甲", ""),
            ("分区甲", "分区乙"),
            ("分区乙", "未知"),
            ("分区乙", ""),
        ] {
            assert!(sample(&TSV.replace(old, new), &html.replace(old, new)).is_err());
        }
        for value in ["=A1", "+1", "@项目", "－1", "＝1", "\u{200b}隐藏", " "] {
            let text = TSV.replace("分区甲\t", &format!("分区甲\t{value}"));
            let filled = html.replacen(BLANK, &format!("<td>{value}</td>"), 1);
            assert!(sample(&text, &filled).is_err());
        }
        assert!(
            sample(
                &format!("分区{TSV}"),
                &html.replacen("</td>", "分区</td>", 1)
            )
            .is_err()
        );
        assert!(sample(TSV.strip_suffix('\t').unwrap(), &html).is_err());
        assert!(sample(&format!("{TSV}\t"), &html).is_err());
        assert!(sample(&format!("{TSV}\n"), &html).is_err());
    }

    fn rectangle(rows: usize, cols: usize, size: &str) -> Result<Table> {
        let headers: Vec<_> = (1..cols).map(|i| format!("列{i}")).collect();
        let mut html = format!(
            "{ROOT}{}</colgroup><tbody>",
            format!(r#"<col width="{size}">"#).repeat(cols)
        );
        let mut lines = Vec::new();
        for i in 0..rows {
            let mut row = vec![String::new(); cols];
            if i == 0 {
                row[1..].clone_from_slice(&headers);
            } else if i == 1 {
                row[0] = "分区".into();
            }
            html.push_str(&format!(
                r#"<tr height="{size}"><td>{}</td></tr>"#,
                row.join("</td><td>")
            ));
            lines.push(row.join("\t"));
        }
        html.push_str(END);
        parse(&lines.join("\n"), &html, &headers, &["分区".into()])
    }

    #[test]
    fn row_column_and_dimension_limits_are_inclusive() {
        assert!(rectangle(2, 2, "1").is_ok());
        assert!(rectangle(40, 13, "4096").is_ok());
        assert!(rectangle(1, 2, "1").is_err());
        assert!(rectangle(41, 2, "1").is_err());
        assert!(rectangle(2, 14, "1").is_err());
        for size in ["", "-1", "0", "1.5", "+1", "4097", "4294967296"] {
            assert!(rectangle(2, 2, size).is_err());
        }
    }
}
