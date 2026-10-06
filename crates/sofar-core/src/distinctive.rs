//! Distinctive tokens (`core/distinctive.ts`, r4-fixes A6/A7): a run of
//! `[A-Za-z0-9_]`, where a `.` or `-` joins two such characters; every other
//! byte, non-ASCII included, separates. Classed by shape, compared by the
//! ASCII-lowercase key. ASCII-only by construction, so bytes here and UTF-16
//! code units there give the same tokens.

use std::collections::HashSet;
use std::sync::OnceLock;

/// `TokenClass`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenClass {
    Camel,
    Snake,
    Kebab,
    Dotted,
    Mixed,
    Acronym,
    Ticked,
    Number,
    Word,
}

/// `Token`: as first written, its key, its class.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token {
    pub text: String,
    pub key: String,
    pub cls: TokenClass,
}

/// `DF_MAX`: a token in more files of the scope than this is common.
pub const DF_MAX: usize = 3;

const STOPWORDS: &str = concat!(
    "about above according across actually added adding after again against agreed along already also although always ",
    "among another answer anything anyway anywhere apart apply applied applies applying around asked asking aside ",
    "available avoid avoids based basis because become becomes before began begin being below besides better ",
    "between beyond bring brings built cannot carry carries cases cause caused causes certain change changed changes ",
    "check checked checks clear clearly close closed comes coming consider count counted counts could create created ",
    "creates currently decide decided decides directly doing done during each early easier easily either else ",
    "elsewhere enough entire entirely equal especially even every everyone everything everywhere exact exactly ",
    "example except exist existing exists expect explain explicit explicitly extra fails false fewer final finally ",
    "first fixed follow followed following follows force forced found further given gives giving going great greater ",
    "group happen happened happens having hence however ignore ignored including indeed inside instead itself ",
    "keeping keeps known large later latest least leave leaves left less letting likely limit little longer looks ",
    "lower made mainly makes making many matter matters maybe means meant might moment more most mostly moved moves ",
    "much must name named names nearly needed needs neither never newer newly next nobody none nothing notice noted ",
    "number often older once only onto order other others otherwise ought outside over overall owned own parts ",
    "passed passes perhaps place placed plain point possible prefer present previous previously probably proper ",
    "quite rather reach reached read reads ready really reason reasons recent rely remain remains remove removed ",
    "request required requires result results return returns right same says second seems seen sense separate ",
    "several shall short should shown shows side simple simply since single small some someone something sometimes ",
    "soon start started starts state stated states still stop stops such suppose sure taken takes taking tells ",
    "than thank that their theirs them themselves then there therefore these they thing things think third this ",
    "those though three through throughout thus today together total towards tried tries truly turn turned twice ",
    "under unless unlike until upon used useful uses using usual usually value values various very wait waits want ",
    "wanted wants whatever when whenever where whereas wherever whether which while whole whom whose wider within ",
    "without works world would write writes written wrong years yourself ",
    "chose chosen choose decision decisions option options operator agent agents session sessions record records ",
    "version versions supersede supersedes superseded replace replaces replaced default defaults allow allowed allows ",
    "field fields always rule rules numbers",
);

const COMMON_ACRONYMS: &str = concat!(
    "api get post put patch delete head options http https url uri json yaml toml xml html css csv pdf sql ",
    "utc gmt uuid guid ascii utf cli env todo note fixme null true false text integer blob int str",
);

const EMPHASIS: &str = "all and any are but can did does for had has her his how its may nor not now off one our out she the too two use was who why yes yet you also each else even just like most must much only once same some such than that them then they this very what when will with";

fn set(
    words: &'static str,
    cell: &'static OnceLock<HashSet<&'static str>>,
) -> &'static HashSet<&'static str> {
    cell.get_or_init(|| words.split(' ').filter(|w| !w.is_empty()).collect())
}

fn stopwords() -> &'static HashSet<&'static str> {
    static S: OnceLock<HashSet<&'static str>> = OnceLock::new();
    set(STOPWORDS, &S)
}
fn common_acronyms() -> &'static HashSet<&'static str> {
    static S: OnceLock<HashSet<&'static str>> = OnceLock::new();
    set(COMMON_ACRONYMS, &S)
}
fn emphasis() -> &'static HashSet<&'static str> {
    static S: OnceLock<HashSet<&'static str>> = OnceLock::new();
    set(EMPHASIS, &S)
}

const fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// `rawTokens`: every raw token, in order, with whether it began inside a
/// backtick span (a span ends at its closing backtick or a newline).
#[must_use]
pub fn raw_tokens(text: &str) -> Vec<(&str, bool)> {
    let bytes = text.as_bytes();
    let n = bytes.len();
    let mut out = Vec::new();
    let mut ticked = false;
    let mut start: Option<(usize, bool)> = None;
    for i in 0..=n {
        let c = bytes.get(i).copied();
        if let Some(c) = c
            && is_word(c)
        {
            if start.is_none() {
                start = Some((i, ticked));
            }
            continue;
        }
        if start.is_some()
            && matches!(c, Some(b'.' | b'-'))
            && bytes.get(i + 1).is_some_and(|&b| is_word(b))
        {
            continue;
        }
        if let Some((s, t)) = start.take() {
            out.push((&text[s..i], t));
        }
        match c {
            Some(b'`') => ticked = !ticked,
            Some(b'\n') => ticked = false,
            _ => {}
        }
    }
    out
}

/// `classify`.
#[must_use]
pub fn classify(token: &str, ticked: bool) -> Option<TokenClass> {
    let b = token.as_bytes();
    let has_letter = b.iter().any(u8::is_ascii_alphabetic);
    if b.first().is_some_and(u8::is_ascii_digit)
        && b.iter()
            .all(|&c| c.is_ascii_digit() || c == b'.' || c == b'-')
    {
        let digits: String = token.chars().filter(char::is_ascii_digit).collect();
        return (digits.trim_start_matches('0').len() >= 2).then_some(TokenClass::Number);
    }
    if token.contains('_') {
        return (has_letter && token.replace('_', "").len() >= 2).then_some(TokenClass::Snake);
    }
    if token.contains('.') {
        return (token.len() >= 4 && token.split('.').all(|p| p.len() >= 2) && has_letter)
            .then_some(TokenClass::Dotted);
    }
    if token.contains('-') {
        return (has_letter && token.len() >= 4).then_some(TokenClass::Kebab);
    }
    if b.windows(2)
        .any(|w| w[0].is_ascii_lowercase() && w[1].is_ascii_uppercase())
    {
        return Some(TokenClass::Camel);
    }
    let key = token.to_ascii_lowercase();
    if b.len() >= 3
        && b[0].is_ascii_uppercase()
        && b[1..]
            .iter()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
    {
        let k = key.as_str();
        return (!(common_acronyms().contains(k)
            || stopwords().contains(k)
            || emphasis().contains(k)))
        .then_some(TokenClass::Acronym);
    }
    let digits_then_letters = {
        let d = b.iter().take_while(|c| c.is_ascii_digit()).count();
        d > 0 && d < b.len() && b[d..].iter().all(u8::is_ascii_alphabetic)
    };
    let letters_then_digits = {
        let l = b.iter().take_while(|c| c.is_ascii_alphabetic()).count();
        l > 0 && l < b.len() && b[l..].iter().all(u8::is_ascii_digit)
    };
    if digits_then_letters || letters_then_digits {
        return (b.len() >= 3).then_some(TokenClass::Mixed);
    }
    if !b.iter().all(u8::is_ascii_alphabetic) {
        return None;
    }
    if ticked {
        return (b.len() >= 3 && !stopwords().contains(key.as_str())).then_some(TokenClass::Ticked);
    }
    (b.len() >= 5 && !stopwords().contains(key.as_str())).then_some(TokenClass::Word)
}

/// `shaped`: distinctive on its shape alone.
#[must_use]
pub const fn shaped(cls: TokenClass) -> bool {
    !matches!(cls, TokenClass::Word | TokenClass::Number)
}

/// `distinctiveTokens`: the classified tokens, first occurrence kept, by key.
#[must_use]
pub fn distinctive_tokens(text: &str) -> Vec<Token> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for (raw, ticked) in raw_tokens(text) {
        let Some(cls) = classify(raw, ticked) else {
            continue;
        };
        let key = raw.to_ascii_lowercase();
        if !seen.insert(key.clone()) {
            continue;
        }
        out.push(Token {
            text: raw.to_owned(),
            key,
            cls,
        });
    }
    out
}

/// `tokenKeys`: the key of every raw token, classified or not.
#[must_use]
pub fn token_keys(text: &str) -> HashSet<String> {
    raw_tokens(text)
        .into_iter()
        .map(|(raw, _)| raw.to_ascii_lowercase())
        .collect()
}

/// `holdsWord`: whether `line` holds `key` as a whole word, ASCII-case-insensitively.
#[must_use]
pub fn holds_word(line: &str, key: &str) -> bool {
    if key.is_empty() {
        return false;
    }
    let hay = line.to_ascii_lowercase();
    let hay = hay.as_bytes();
    let k = key.as_bytes();
    let mut from = 0;
    while from + k.len() <= hay.len() {
        let Some(off) = hay[from..].windows(k.len()).position(|w| w == k) else {
            return false;
        };
        let at = from + off;
        let before = at.checked_sub(1).map(|i| hay[i]);
        let after = hay.get(at + k.len()).copied();
        if !before.is_some_and(is_word) && !after.is_some_and(is_word) {
            return true;
        }
        from = at + 1;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_and_classes_follow_the_typescript() {
        use TokenClass::{Acronym, Camel, Dotted, Kebab, Mixed, Number, Snake, Ticked, Word};
        let raw: Vec<&str> = raw_tokens("use `past_due`, at-risk and pricesIncludeTax.")
            .into_iter()
            .map(|(t, _)| t)
            .collect();
        assert_eq!(
            raw,
            ["use", "past_due", "at-risk", "and", "pricesIncludeTax"]
        );
        let got: Vec<(String, TokenClass)> = distinctive_tokens(
            "FIFO 168h reverse_charge pricesIncludeTax money.ts at-risk 30 2 stackable never `now` e.g NOT API",
        )
        .into_iter()
        .map(|t| (t.text, t.cls))
        .collect();
        let want: Vec<(String, TokenClass)> = [
            ("FIFO", Acronym),
            ("168h", Mixed),
            ("reverse_charge", Snake),
            ("pricesIncludeTax", Camel),
            ("money.ts", Dotted),
            ("at-risk", Kebab),
            ("30", Number),
            ("stackable", Word),
            ("now", Ticked),
        ]
        .into_iter()
        .map(|(t, c)| (t.to_owned(), c))
        .collect();
        assert_eq!(got, want);
        assert!(holds_word("const TTL_DAYS = 30", "30"));
        assert!(!holds_word("const x = 300", "30"));
        assert!(holds_word("isFIFO(fifo)", "fifo"));
        assert!(!holds_word("isfifo", "fifo"));
    }
}
