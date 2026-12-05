use super::*;

/// Slice `source` by UTF-16 offsets (the browser's index space).
fn utf16_slice(source: &str, (start, end): Span) -> String {
    let units: Vec<u16> = source.encode_utf16().collect();
    String::from_utf16_lossy(&units[start..end])
}

/// Map the spoken word `word` (its `occurrence`-th appearance) back to the
/// raw text and return what it highlights.
fn highlight(source: &str, spoken: &str, word: &str, occurrence: usize) -> Option<String> {
    let byte = spoken
        .match_indices(word)
        .nth(occurrence)
        .unwrap_or_else(|| panic!("{word:?} #{occurrence} not in {spoken:?}"))
        .0;
    let start = spoken[..byte].encode_utf16().count();
    let end = start + word.encode_utf16().count();
    align(source, spoken)
        .source_span_utf16(start, end)
        .map(|span| utf16_slice(source, span))
}

#[test]
fn whitespace_collapse_and_repeated_words_map_each_occurrence() {
    let source = "First para.\n\nSecond one here.";
    let spoken = "First para. Second one here.";
    assert_eq!(
        highlight(source, spoken, "Second", 0).as_deref(),
        Some("Second")
    );
    assert_eq!(
        highlight(source, spoken, "First", 0).as_deref(),
        Some("First")
    );

    let repeated = align("buffalo buffalo\nbuffalo", "buffalo buffalo buffalo");
    assert_eq!(repeated.source_span_utf16(16, 23), Some((16, 23)));
    assert_eq!(repeated.source_span_utf16(0, 7), Some((0, 7)));
}

/// The live 2026-09-10 failure: one `%` in a 1,944-character selection
/// expanded to " percent", and the whole reading lost word highlighting.
#[test]
fn percent_expansion_costs_only_the_inserted_word() {
    let source = "Around 10-20% of measles cases result in hospitalization.";
    let spoken =
        crate::sanitize::sanitize_text(source, &crate::config::SanitizationConfig::default());
    assert!(spoken.contains("percent"), "{spoken:?}");
    for word in ["Around", "10", "20", "of", "measles", "hospitalization"] {
        assert_eq!(
            highlight(source, &spoken, word, 0).as_deref(),
            Some(word),
            "{word:?} lost its origin"
        );
    }
    // The invented word points at the punctuation it was expanded from.
    assert_eq!(
        highlight(source, &spoken, "percent", 0).as_deref(),
        Some("%")
    );
}

#[test]
fn deletions_do_not_drift_the_words_after_them() {
    let source = "See https://example.com/x now, really now.";
    let spoken =
        crate::sanitize::sanitize_text(source, &crate::config::SanitizationConfig::default());
    assert_eq!(highlight(source, &spoken, "See", 0).as_deref(), Some("See"));
    assert_eq!(
        highlight(source, &spoken, "really", 0).as_deref(),
        Some("really")
    );
}

#[test]
fn same_length_folds_still_map_to_the_raw_form() {
    // Curly quotes and a Cyrillic homoglyph both fold 1 unit → 1 unit.
    assert_eq!(
        highlight(
            "The \u{201C}platform\u{201D} shipped",
            "The \"platform\" shipped",
            "platform",
            0
        )
        .as_deref(),
        Some("platform")
    );
    assert_eq!(
        highlight("The \u{0441}at sat", "The cat sat", "cat", 0).as_deref(),
        Some("\u{0441}at")
    );
}

#[test]
fn punctuation_only_and_empty_ranges_have_no_word() {
    let alignment = align("a, b", "a, b");
    assert_eq!(alignment.source_span_utf16(1, 2), None, "the comma");
    assert_eq!(alignment.source_span_utf16(2, 2), None, "empty range");
    assert_eq!(alignment.source_span_utf16(400, 410), None, "past the end");
}

#[test]
fn surrogate_pairs_keep_the_following_words_aligned() {
    let source = "a \u{1F44D}\u{1F3FD} b\nc";
    let spoken = "a  b c";
    let alignment = align(source, spoken);
    // Source UTF-16: a=0, sp=1, thumb=2..4, tone=4..6, sp=6, b=7, sp=8, c=9.
    assert_eq!(
        alignment.source_span_utf16(3, 4),
        Some((7, 8)),
        "b, not the emoji"
    );
    assert_eq!(alignment.source_span_utf16(5, 6), Some((9, 10)));
}

/// Every word of real prose keeps its exact origin through the punctuation
/// rewrites (em dash, ellipsis, parentheses) the sanitizer applies.
#[test]
fn punctuation_rewrites_preserve_every_word_source_span() {
    let gwern = "When I came across this quote, I was struck by its relevance to one of Eliezer Yudkowsky\u{2019}s \u{2018}beisutsukai\u{2019} posts about finding the successor to quantum mechanics, \u{201C}The Failures of Eld Science\u{201D}.\nI meant to write an essay on how interesting it is that we intellectually know that many of our current theories must be wrong, and even have pretty good ideas as to which ones, but we still cannot psychologically tackle them with the same energy as if we had some anomaly or paradox to explain, or have the benefit of hindsight. The students in Eliezer\u{2019}s story know that quantum mechanics is wrong; someone with a well-verified observation contradicting quantum mechanics knows that it is wrong (replace \u{2018}quantum\u{2019} with \u{2018}classical\u{2019} as you wish). They will achieve better results than a battalion of conventional QMists.\nBut nothing quite gelled.";
    let words = regex::Regex::new(r"\p{L}+").unwrap();
    for source in [
        gwern,
        "Anthropic \u{2014} and previously OpenAI \u{2014} has resigned.",
        "buffalo (buffalo) buffalo \u{2014} buffalo.",
        "text (aside), more (another). After.",
        "text(aside)more\u{2014}After.",
        "\u{2014} Opening words (aside).",
        "(Opening words) after.",
        "Text \u{2014}",
        "\u{1D11E} Before (aside) after \u{2014} final.",
        "Before \u{FF08}aside\u{FF09} after.",
        "Before (outer (inner) end) after.",
        "Your disclaimer fell wide\u{2026} The factor I had in mind.",
        "\u{1D11E} Word\u{2026} word \u{2014} word\u{2026} final.",
        ", They didn\u{2019}t know the answer.",
        "Nice \u{1F44D} work, everyone.",
    ] {
        let spoken =
            crate::sanitize::sanitize_text(source, &crate::config::SanitizationConfig::default());
        let alignment = align(source, &spoken);
        let source_words: Vec<_> = words.find_iter(source).collect();
        let spoken_words: Vec<_> = words.find_iter(&spoken).collect();
        assert_eq!(source_words.len(), spoken_words.len(), "{source:?}");
        for (raw, said) in source_words.into_iter().zip(spoken_words) {
            let start = spoken[..said.start()].encode_utf16().count();
            let end = start + said.as_str().encode_utf16().count();
            assert_eq!(
                alignment.source_span_utf16(start, end),
                Some((
                    source[..raw.start()].encode_utf16().count(),
                    source[..raw.end()].encode_utf16().count(),
                )),
                "Wrong origin for {:?} in {source:?}",
                said.as_str(),
            );
        }
    }
}

/// A wholesale rewrite has no anchors left; the highlight stays on the
/// remaining selection instead of walking off onto unrelated words.
#[test]
fn unrecoverable_divergence_falls_back_to_the_remaining_passage() {
    let source = "alpha bravo charlie delta";
    let spoken = "alpha zulu yankee xray";
    let alignment = align(source, spoken);
    assert_eq!(
        alignment.source_span_utf16(0, 5),
        Some((0, 5)),
        "alpha still exact"
    );
    let (start, end) = alignment.source_span_utf16(6, 10).unwrap();
    assert_eq!(utf16_slice(source, (start, end)), "bravo charlie delta");
}

#[test]
fn widen_word_span_handles_punctuation_whitespace_surrogates_and_cjk() {
    let wide_of = |raw_str: &str, span: Span| {
        let raw: Vec<u16> = raw_str.encode_utf16().collect();
        utf16_slice(raw_str, widen_word_span(&raw, span))
    };

    let punct = "Hello, world! Really.";
    assert_eq!(wide_of(punct, (0, 5)), "Hello,");
    assert_eq!(wide_of(punct, (7, 12)), "world!");
    assert_eq!(wide_of(punct, (14, 20)), "Really.");

    let quoted = "\"read this,\" he said";
    assert_eq!(wide_of(quoted, (1, 5)), "\"read");
    assert_eq!(wide_of(quoted, (6, 10)), "this,\"");
    assert_eq!(wide_of(quoted, (13, 15)), "he");

    let dash = "one — two";
    assert_eq!(wide_of(dash, (0, 3)), "one —");
    assert_eq!(wide_of(dash, (6, 9)), "two");

    let emoji = "nice \u{1F44D} work";
    assert_eq!(wide_of(emoji, (0, 4)), "nice \u{1F44D}");
    assert_eq!(wide_of(emoji, (8, 12)), "work");

    let cjk = "你好，世界！";
    assert_eq!(wide_of(cjk, (0, 2)), "你好，");
    assert_eq!(wide_of(cjk, (3, 5)), "世界！");

    assert_eq!(wide_of("end...", (0, 3)), "end...");
}

/// Click-to-seek: a raw click offset resolves to the spoken word whose
/// widened span reaches it, so a click on trailing punctuation seeks to the
/// word it punctuates and a click in pure whitespace moves to the next word.
#[test]
fn spoken_offset_at_raw_resolves_click_positions() {
    let resolve = |source: &str, spoken: &str, offset: usize| {
        let raw: Vec<u16> = source.encode_utf16().collect();
        align(source, spoken)
            .spoken_offset_at_raw(&raw, offset)
            .map(|at| utf16_slice(spoken, (at, spoken.encode_utf16().count())))
    };

    let source = "Hello, world! Really.";
    // Click inside a word: that word's spoken start.
    assert_eq!(
        resolve(source, source, 2).as_deref(),
        Some("Hello, world! Really.")
    );
    // Click on the comma after "Hello": the caption gap model gives it to
    // the word before, so it still lands on "Hello".
    assert_eq!(
        resolve(source, source, 5).as_deref(),
        Some("Hello, world! Really.")
    );
    // Click on the space between the words: the next word, "world".
    assert_eq!(
        resolve(source, source, 6).as_deref(),
        Some("world! Really.")
    );
    // Offset past the text (a stale click): no word reaches it.
    let raw_len = source.encode_utf16().count();
    let raw: Vec<u16> = source.encode_utf16().collect();
    assert_eq!(
        align(source, source).spoken_offset_at_raw(&raw, raw_len),
        None
    );

    // A sanitized rewrite: clicking the "%" that became "percent" resolves
    // into its number's spoken words — the caption gap model hands trailing
    // punctuation to the word before it.
    let spoken = crate::sanitize::sanitize_text(
        "Around 10-20% of cases.",
        &crate::config::SanitizationConfig::default(),
    );
    let raw_offset = "Around 10-20% of cases.".find('%').unwrap();
    let resolved = resolve("Around 10-20% of cases.", &spoken, raw_offset).unwrap();
    assert!(
        resolved.starts_with("20 percent"),
        "click on '%' should land on its number's spoken words: {resolved:?}"
    );

    // Whitespace collapse: a click on the blank line between paragraphs
    // (kept in the raw text) resolves to the next spoken word.
    let raw = "First para.\n\nSecond one here.";
    let spoken = "First para. Second one here.";
    assert_eq!(
        resolve(raw, spoken, 13).as_deref(),
        Some("Second one here.")
    );
}
