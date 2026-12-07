use super::*;

fn default_config() -> PaginationConfig {
    PaginationConfig::default()
}

#[test]
fn paginate_fast_paths_return_single_fragment() {
    let disabled = PaginationConfig {
        enabled: false,
        ..default_config()
    };
    let long = "This is a very long text that should normally be split into multiple fragments for proper TTS processing.";
    let frags = paginate_text(long, &disabled);
    assert_eq!(frags.len(), 1);
    assert_eq!(frags[0].text, long);

    let big = PaginationConfig {
        enabled: true,
        fragment_size: 2000,
    };
    assert_eq!(paginate_text("Short text.", &big)[0].text, "Short text.");
    assert_eq!(paginate_text("", &default_config())[0].text, "");

    let exact_cfg = PaginationConfig {
        enabled: true,
        fragment_size: 100,
    };
    let exact = "A".repeat(99) + ".";
    let exact_frags = paginate_text(&exact, &exact_cfg);
    assert_eq!(exact_frags.len(), 1);
    assert_eq!(exact_frags[0].text, exact);

    let ws_cfg = PaginationConfig {
        enabled: true,
        fragment_size: 5,
    };
    let ws = paginate_text("          ", &ws_cfg);
    assert_eq!(ws.len(), 1);
    assert_eq!(ws[0].text, "          ");
}

#[test]
fn test_should_paginate() {
    let config = PaginationConfig {
        enabled: true,
        fragment_size: 100,
    };
    assert!(!should_paginate("Short text.", &config));
    assert!(should_paginate("A".repeat(200).as_str(), &config));

    let disabled = PaginationConfig {
        enabled: false,
        ..default_config()
    };
    assert!(!should_paginate(&"A".repeat(200), &disabled));
}

#[test]
fn sentence_boundaries_cover_ascii_and_cjk_marks() {
    let periods = detect_sentence_boundaries("First sentence. Second sentence. Third sentence.");
    assert_eq!(periods.len(), 3);
    assert!(periods.iter().all(|b| b.delimiter == '.'));

    assert!(detect_sentence_boundaries("Hello! World! Test!").len() >= 2);
    assert!(detect_sentence_boundaries("Who? What? Where?").len() >= 2);

    let cjk = detect_sentence_boundaries("这是第一句。这是第二句！这是第三句？");
    assert_eq!(
        cjk.iter().map(|b| b.delimiter).collect::<Vec<_>>(),
        vec!['。', '！', '？']
    );
}

#[test]
fn abbreviations_and_decimal_or_version_periods_are_not_sentence_ends() {
    assert_eq!(
        detect_sentence_boundaries("Mr. Smith went to the store. Dr. Jones was there.").len(),
        2
    );
    assert_eq!(
        detect_sentence_boundaries("We have apples, oranges, etc. Then we have bananas.").len(),
        1
    );
    assert!(
        !detect_sentence_boundaries("Use e.g. apples and i.e. oranges. Then buy more.").is_empty()
    );
    assert!(
        !detect_sentence_boundaries("MR. Smith and mrs. Jones. DR. Williams is here.").is_empty()
    );
    assert_eq!(
        detect_sentence_boundaries(
            "Upgrade to v0.2.10 now. It fixes pi at 3.14 and example.com too."
        )
        .len(),
        2
    );
}

#[test]
fn paginate_splits_at_sentence_boundaries_and_preserves_content() {
    let cases = [
        (
            50,
            "This is sentence one. This is sentence two. This is sentence three. This is sentence four. This is sentence five.",
        ),
        (
            100,
            &format!("{}. {}. {}.", "A".repeat(80), "B".repeat(40), "C".repeat(40)),
        ),
        (
            400,
            &("Short. ".to_owned()
                + &"This is a much longer sentence with many more words. ".repeat(5)
                + "Brief. "
                + &"Another very long sentence that goes on and on. ".repeat(3)),
        ),
    ];
    for (fragment_size, text) in cases {
        let config = PaginationConfig {
            enabled: true,
            fragment_size,
        };
        let fragments = paginate_text(text, &config);
        assert!(
            fragments.len() > 1,
            "expected split for size {fragment_size}"
        );
        for (i, fragment) in fragments.iter().enumerate() {
            assert_eq!(fragment.index, i);
            assert_eq!(fragment.total, fragments.len());
            if fragment.index + 1 < fragment.total && !fragment.text.is_empty() {
                let last_char = fragment.text.chars().last().unwrap();
                assert!(is_sentence_end(last_char), "{}", fragment.text);
            }
        }
        let combined: String = fragments.iter().map(|f| f.text.as_str()).collect();
        assert_eq!(combined.replace(' ', ""), text.replace(' ', ""));
    }
}

#[test]
fn test_paginate_with_various_fragment_sizes_same_text() {
    let text = "This is sentence one. This is sentence two. This is sentence three. This is sentence four. This is sentence five.";
    let mut previous_count = usize::MAX;
    for size in [50, 100, 200, 500] {
        let config = PaginationConfig {
            enabled: true,
            fragment_size: size,
        };
        let fragments = paginate_text(text, &config);
        assert!(fragments.len() <= previous_count);
        previous_count = fragments.len();
    }
}

#[test]
fn test_force_split_never_breaks_a_word() {
    let config = PaginationConfig {
        enabled: true,
        fragment_size: 20,
    };
    let text = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu";
    let fragments = paginate_text(text, &config);
    assert!(fragments.len() > 1);
    for fragment in &fragments {
        let trimmed = fragment.text.trim();
        assert!(!trimmed.is_empty());
        assert!(fragment.text.starts_with(trimmed) && fragment.text.ends_with(trimmed));
    }
    let rejoined: String = fragments
        .iter()
        .map(|f| f.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    for word in text.split_whitespace() {
        assert!(rejoined.split_whitespace().any(|w| w == word));
    }
}

#[test]
fn test_oversized_tail_after_a_short_sentence_is_split() {
    let config = PaginationConfig {
        enabled: true,
        fragment_size: 50,
    };
    let tail = "word ".repeat(40);
    let text = format!("Short. {}", tail.trim());
    let fragments = paginate_text(&text, &config);
    assert!(fragments.len() > 1);
    for fragment in &fragments {
        assert!(fragment.text.chars().count() <= config.fragment_size as usize);
    }
}

#[test]
fn test_missing_space_after_sentence_period_stays_word_safe() {
    let text = "The sky is blue.It looks nice.";
    let fragments = paginate_text(
        text,
        &PaginationConfig {
            enabled: true,
            fragment_size: 12,
        },
    );
    assert!(fragments.len() > 1, "expected force split: {fragments:?}");
    assert!(
        fragments
            .iter()
            .any(|f| f.text.split_whitespace().any(|w| w == "blue.It")),
        "blue.It must stay intact: {:?}",
        fragments.iter().map(|f| &f.text).collect::<Vec<_>>()
    );
    for fragment in &fragments {
        for word in fragment.text.split_whitespace() {
            assert!(
                text.split_whitespace().any(|w| w == word),
                "fragment word {word:?} is not a whole source word"
            );
        }
    }
}

#[test]
fn initialisms_identifiers_and_punctuated_latin_tokens_stay_whole() {
    let config = PaginationConfig {
        enabled: true,
        fragment_size: 40,
    };
    for token in [
        "U.S.A.",
        "Ph.D.",
        "System.Console",
        "README.TXT",
        "192.168.1.1",
    ] {
        let text = format!("Please send the parcel to the {token} office and confirm");
        let fragments = paginate_text(&text, &config);
        for fragment in &fragments {
            for word in fragment.text.split_whitespace() {
                assert!(text.split_whitespace().any(|w| w == word));
            }
        }
        assert!(fragments
            .iter()
            .any(|f| f.text.split_whitespace().any(|w| w == token)));
    }

    let tight = "Send it to the U.S.A. office now and Ph.D. students later on";
    let tight_frags = paginate_text(
        tight,
        &PaginationConfig {
            enabled: true,
            fragment_size: 12,
        },
    );
    for fragment in &tight_frags {
        for word in fragment.text.split_whitespace() {
            assert!(
                tight.split_whitespace().any(|w| w == word),
                "fragment word {word:?} is not a whole source word"
            );
        }
    }

    for token in [
        "https://example.com/some/very/long/path/that/keeps/going/and/going",
        "client/server",
        "1,000,000",
        "https://example.com/path?token=abcdef",
        "https://example.com/.well-known/security.txt",
        "../path/file.txt",
        "some_.name",
        "Hello!World?Test",
    ] {
        let fragments = paginate_text(
            &format!("before {token} after"),
            &PaginationConfig {
                enabled: true,
                fragment_size: 5,
            },
        );
        assert!(fragments.iter().any(|fragment| fragment.text == token));
    }
}

#[test]
fn oversized_token_is_kept_whole_below_hard_cap_and_split_above() {
    let small_cfg = PaginationConfig {
        enabled: true,
        fragment_size: 20,
    };
    let token = "x".repeat(70);
    let fragments = paginate_text(&format!("alpha {token} omega"), &small_cfg);
    assert!(fragments.iter().any(|f| f.text == token));

    let cap_cfg = PaginationConfig {
        enabled: true,
        fragment_size: 50,
    };
    let huge = "y".repeat(TOKEN_HARD_CAP + 100);
    assert!(paginate_text(&huge, &cap_cfg).len() > 1);
}

#[test]
fn non_latin_scripts_split_on_clause_and_danda_boundaries() {
    let cjk = "这是第一句话，这是第二句话，这是第三句话，这是第四句话";
    let ranges = force_split_ranges(cjk, 12);
    assert!(ranges.len() > 1);
    let chars: Vec<char> = cjk.chars().collect();
    for (_, end) in &ranges {
        if *end < chars.len() {
            assert!(is_cjk_clause_delimiter(chars[*end - 1]));
        }
    }

    let hindi = "यह एक परीक्षण वाक्य है। ".repeat(6);
    let hindi_frags = paginate_text(
        &hindi,
        &PaginationConfig {
            fragment_size: 60,
            ..default_config()
        },
    );
    assert!(hindi_frags.len() > 1);
    for fragment in &hindi_frags {
        assert!(fragment.text.ends_with('।'));
        for word in fragment.text.split_whitespace() {
            assert!(hindi.split_whitespace().any(|w| w == word));
        }
    }
}

/// Sentences of exactly 40 characters (39 letters and a period) joined by one
/// space, so n sentences take 41n - 1 characters and every count is arithmetic.
fn forty_char_sentences(count: usize) -> String {
    vec![format!("{}.", "w".repeat(39)); count].join(" ")
}

fn sentence_counts(fragments: &[TextFragment]) -> Vec<usize> {
    fragments
        .iter()
        .map(|f| f.text.matches('.').count())
        .collect()
}

fn config_with_size(fragment_size: u32) -> PaginationConfig {
    PaginationConfig {
        enabled: true,
        fragment_size,
    }
}

#[test]
fn fragment_budget_doubles_from_first_fragment_chars_up_to_fragment_size() {
    assert_eq!(FIRST_FRAGMENT_CHARS, 150);
    assert_eq!(fragment_budget(0, 600), 150);
    assert_eq!(fragment_budget(1, 600), 300);
    assert_eq!(fragment_budget(2, 600), 600);
    assert_eq!(fragment_budget(9, 600), 600);
    assert_eq!(fragment_budget(1, 1000), 300);
    assert_eq!(fragment_budget(3, 1000), 1000);
    assert_eq!(fragment_budget(0, 149), 149, "below the first budget: flat");
    assert_eq!(fragment_budget(0, 100), 100);
    assert_eq!(fragment_budget(7, 100), 100);
    assert_eq!(
        fragment_budget(1, 150),
        150,
        "exactly the first budget: flat"
    );
}

#[test]
fn first_fragment_is_capped_and_sentence_aligned_on_long_text() {
    let text = (0..30)
        .map(|i| format!("Sentence {i} says a few short words here."))
        .collect::<Vec<_>>()
        .join(" ");
    let fragments = paginate_text(&text, &config_with_size(600));
    assert!(fragments.len() > 2, "expected several fragments");

    let first = &fragments[0].text;
    assert!(
        first.chars().count() <= FIRST_FRAGMENT_CHARS,
        "first fragment is {} chars: {first:?}",
        first.chars().count()
    );
    assert!(
        first.ends_with('.'),
        "first fragment must end on a sentence: {first:?}"
    );
    assert!(first.starts_with("Sentence 0 "));

    for fragment in &fragments[..fragments.len() - 1] {
        assert!(fragment.text.ends_with('.'), "{:?}", fragment.text);
    }
    let rebuilt = fragments
        .iter()
        .map(|f| f.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    assert_eq!(rebuilt, text, "whole sentences only, nothing lost");
}

#[test]
fn fragment_budgets_double_then_hold_at_fragment_size() {
    // Budgets 150, 300, then 600: 3, 7, and 14 forty-character sentences fit.
    // The final two sentences make the last fragment.
    let text = forty_char_sentences(40);
    let fragments = paginate_text(&text, &config_with_size(600));
    assert_eq!(sentence_counts(&fragments), vec![3, 7, 14, 14, 2]);
    assert!(fragments.iter().all(|f| f.text.chars().count() <= 600));
}

#[test]
fn first_sentence_longer_than_first_budget_stays_whole_below_fragment_size() {
    let long = format!("{}.", "word ".repeat(80).trim_end());
    assert_eq!(long.chars().count(), 400);
    let tail = vec!["Short one here."; 20].join(" ");
    let text = format!("{long} {tail}");

    let fragments = paginate_text(&text, &config_with_size(600));
    assert!(fragments.len() > 1, "expected a split");
    assert_eq!(
        fragments[0].text, long,
        "a sentence over the budget is kept whole below fragment_size"
    );
}

#[test]
fn short_text_within_fragment_size_stays_one_fragment() {
    // Reason for the 122-char text: the first-budget rule now splits any text over 150 chars.
    let text = forty_char_sentences(3);
    assert!(text.chars().count() <= FIRST_FRAGMENT_CHARS);
    let fragments = paginate_text(&text, &config_with_size(600));
    assert_eq!(fragments.len(), 1);
    assert_eq!(fragments[0].text, text);
}

#[test]
fn fragment_size_at_most_first_fragment_chars_keeps_one_flat_budget() {
    let text = forty_char_sentences(20);
    for (size, per_fragment) in [(100u32, 2usize), (150, 3)] {
        let fragments = paginate_text(&text, &config_with_size(size));
        let counts = sentence_counts(&fragments);
        let (last, full) = counts.split_last().expect("fragments");
        assert!(
            full.iter().all(|&n| n == per_fragment),
            "size {size}: {counts:?}"
        );
        assert!(*last <= per_fragment, "size {size}: {counts:?}");
        assert!(fragments
            .iter()
            .all(|f| f.text.chars().count() <= size as usize));
    }
}

#[test]
fn unpunctuated_tail_after_short_sentence_respects_first_budget() {
    // "Short." then 700 chars with no sentence end: the tail is one sentence.
    let tail = "word ".repeat(140);
    let text = format!("Short. {}", tail.trim_end());
    let fragments = paginate_text(&text, &config_with_size(600));
    assert_eq!(
        fragments[0].text, "Short.",
        "the short sentence closes first"
    );
    assert!(fragments.len() > 1);
    let words: usize = fragments
        .iter()
        .map(|f| f.text.split_whitespace().count())
        .sum();
    assert_eq!(words, text.split_whitespace().count());
}

#[test]
fn small_fragment_sizes_keep_the_flat_greedy_split() {
    // Golden output recorded before the first-fragment budget existed. Sizes
    // below FIRST_FRAGMENT_CHARS (and the flat tail rule) must not change.
    let short_then_tail = format!("Short. {}", "word ".repeat(40).trim_end());
    let mixed = "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs! How vexingly quick daft zebras jump? A sentence that is definitely going to be much longer than the configured fragment size limit for this particular test case. Tiny. Done with the mixed sample text here, and more words follow so that the total is long enough to split into several pieces.";
    let texts = |text: &str, size: u32| -> Vec<String> {
        paginate_text(text, &config_with_size(size))
            .into_iter()
            .map(|f| f.text)
            .collect()
    };
    assert_eq!(
        texts(&short_then_tail, 40),
        [
            "Short. word word word word word word",
            "word word word word word word word word",
            "word word word word word word word word",
            "word word word word word word word word",
            "word word word word word word word word",
            "word word",
        ]
    );
    assert_eq!(
        texts(mixed, 40),
        [
            "The quick brown fox jumps over the lazy",
            "dog.",
            "Pack my box with five dozen liquor jugs!",
            "How vexingly quick daft zebras jump?",
            "A sentence that is definitely going to",
            "be much longer than the configured",
            "fragment size limit for this particular",
            "test case.",
            "Tiny.",
            "Done with the mixed sample text here,",
            "and more words follow so that the total",
            "is long enough to split into several",
            "pieces.",
        ]
    );
    assert_eq!(
        texts(&short_then_tail, 120),
        [
        "Short. word word word word word word word word word word word word word word word word word word word word word word",
        "word word word word word word word word word word word word word word word word word word",
    ]
    );
    assert_eq!(
        texts(mixed, 120),
        [
        "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs!",
        "How vexingly quick daft zebras jump?",
        "A sentence that is definitely going to be much longer than the configured fragment size limit for this particular test",
        "case.",
        "Tiny.",
        "Done with the mixed sample text here, and more words follow so that the total is long enough to split into several",
        "pieces.",
    ]
    );
    assert_eq!(
        texts(&short_then_tail, 149),
        [
        "Short. word word word word word word word word word word word word word word word word word word word word word word word word word word word word",
        "word word word word word word word word word word word word",
    ]
    );
    assert_eq!(
        texts(mixed, 149),
        [
        "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs! How vexingly quick daft zebras jump?",
        "A sentence that is definitely going to be much longer than the configured fragment size limit for this particular test case. Tiny.",
        "Done with the mixed sample text here, and more words follow so that the total is long enough to split into several pieces.",
    ]
    );
}

/// Sentence of exactly `len` characters: `len - 1` letters and a period.
fn sentence_of(len: usize) -> String {
    format!("{}.", "w".repeat(len - 1))
}

#[test]
fn text_longer_than_first_budget_is_paginated() {
    // The first budget is the threshold: 150 chars at the default fragment_size.
    assert_eq!(MIN_FIRST_FRAGMENT_CHARS, 40);
    let config = config_with_size(600);
    assert!(!should_paginate(&"A".repeat(150), &config));
    assert!(should_paginate(&"A".repeat(151), &config));
    // A fragment_size below the first budget lowers the threshold to it.
    let small = config_with_size(100);
    assert!(!should_paginate(&"A".repeat(100), &small));
    assert!(should_paginate(&"A".repeat(101), &small));
}

#[test]
fn medium_text_splits_into_a_capped_first_fragment() {
    // Two 100-char sentences make 201 chars: over the first budget, so they split.
    let text = format!("{} {}", sentence_of(100), sentence_of(100));
    let fragments = paginate_text(&text, &config_with_size(600));
    assert_eq!(fragments.len(), 2);
    assert_eq!(fragments[0].text, sentence_of(100));
    assert_eq!(fragments[1].text, sentence_of(100));
}

#[test]
fn medium_text_that_cannot_split_comes_back_unchanged() {
    // One unbreakable 300-char sentence, padded: no split point, so the text is returned as given.
    let text = format!("  {}  ", "w".repeat(300));
    let fragments = paginate_text(&text, &config_with_size(600));
    assert_eq!(fragments.len(), 1);
    assert_eq!(fragments[0].text, text);
    assert_eq!(fragments[0].source_start, 0);
    assert_eq!(fragments[0].source_end, text.encode_utf16().count());
}

#[test]
fn short_opener_takes_the_next_sentence_past_the_first_budget() {
    // "Hello." is 6 chars, and the 400-char sentence cannot join it within 150.
    let long = sentence_of(400);
    let text = format!("Hello. {long} The end.");
    let fragments = paginate_text(&text, &config_with_size(600));
    assert_eq!(fragments.len(), 2);
    assert_eq!(fragments[0].text, format!("Hello. {long}"));
    assert_eq!(fragments[0].text.chars().count(), 407);
    assert_eq!(fragments[1].text, "The end.");
}

#[test]
fn short_opener_packs_a_sentence_that_fits_the_first_budget() {
    let short = sentence_of(60);
    let long = sentence_of(200);
    let text = format!("Hello. {short} {long}");
    let fragments = paginate_text(&text, &config_with_size(600));
    assert_eq!(fragments.len(), 2);
    assert_eq!(fragments[0].text, format!("Hello. {short}"));
    assert!(fragments[0].text.chars().count() <= FIRST_FRAGMENT_CHARS);
    assert_eq!(fragments[1].text, long);
}

#[test]
fn first_fragment_of_forty_five_chars_is_not_extended() {
    let first = sentence_of(45);
    let long = sentence_of(400);
    let text = format!("{first} {long} Tail.");
    let fragments = paginate_text(&text, &config_with_size(600));
    assert_eq!(fragments[0].text, first);
    assert_eq!(fragments[1].text, long);
}

#[test]
fn short_opener_before_an_unpunctuated_tail_takes_the_tail() {
    let tail = "word ".repeat(80);
    let text = format!("Hello. {}", tail.trim_end());
    let fragments = paginate_text(&text, &config_with_size(600));
    assert_eq!(fragments.len(), 1);
    assert_eq!(fragments[0].text, text);
}

#[test]
fn short_opener_stays_alone_when_the_next_sentence_exceeds_fragment_size() {
    // The 700-char sentence cannot join within fragment_size, so the existing force-split applies.
    let long = format!("{}.", vec!["word"; 140].join(" "));
    let text = format!("Hello. {long}");
    let fragments = paginate_text(&text, &config_with_size(600));
    assert_eq!(fragments[0].text, "Hello.");
    assert!(fragments[1..].iter().all(|f| f.text.chars().count() <= 600));
}

#[test]
fn ramp_keeps_every_character_and_each_budget_on_random_text() {
    // Deterministic xorshift corpus. Each fragment fits its budget unless it is
    // one sentence (no source boundary inside its span), and no character is lost.
    let pieces = [
        "Hello",
        "world",
        "Mr.",
        "e.g.",
        "3.14",
        "U.S.A.",
        "a",
        "word",
        "!",
        "?",
        ".",
        ",",
        " ",
        "  ",
        "\n",
        "这是。",
        "example.com",
        "Hi!There",
        "etc.",
        "end",
        "Dr.",
        "...",
        "Ph.D.",
        "blue.It",
        "short.",
        "lorem ipsum dolor sit amet consectetur.",
    ];
    let mut seed: u64 = 0x2545_F491_4F6C_DD1D;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    for round in 0..300u32 {
        let mut text = String::new();
        for _ in 0..(next() % 120) + 1 {
            text.push_str(pieces[(next() % pieces.len() as u64) as usize]);
            if next() % 2 == 0 {
                text.push(' ');
            }
        }
        let content: String = text.chars().filter(|c| !c.is_whitespace()).collect();
        let source_boundaries = detect_sentence_boundaries(&text);
        let mut utf16_to_char = std::collections::HashMap::new();
        let mut offset = 0usize;
        for (index, ch) in text.chars().enumerate() {
            utf16_to_char.insert(offset, index);
            offset += ch.len_utf16();
        }
        utf16_to_char.insert(offset, text.chars().count());

        for size in [200u32, 300, 600] {
            if text.chars().count() <= fragment_budget(0, size as usize) {
                continue; // one fragment by the first-budget rule: no budget applies
            }
            let frags = paginate_text(&text, &config_with_size(size));
            let out: String = frags
                .iter()
                .flat_map(|f| f.text.chars())
                .filter(|c| !c.is_whitespace())
                .collect();
            assert_eq!(out, content, "round {round} size {size}");
            for f in &frags {
                let budget = fragment_budget(f.index, size as usize);
                // The budget applies to the spoken text. A single-fragment result keeps
                // its padding, so measure the trimmed text and its source span.
                let spoken = f.text.trim();
                if spoken.chars().count() <= budget || !spoken.contains(char::is_whitespace) {
                    continue;
                }
                let lead = f.text.chars().take_while(|c| c.is_whitespace()).count();
                let trail = f
                    .text
                    .chars()
                    .rev()
                    .take_while(|c| c.is_whitespace())
                    .count();
                let start = utf16_to_char[&f.source_start] + lead;
                let end = utf16_to_char[&f.source_end] - trail;
                let inner: Vec<usize> = source_boundaries
                    .iter()
                    .filter(|b| b.position >= start && b.position + 1 < end)
                    .map(|b| b.position + 1)
                    .collect();
                // Over budget is allowed only for fragment 1 under the minimum-first-fragment
                // rule: its opener (every sentence before the last inner boundary) is under
                // MIN_FIRST_FRAGMENT_CHARS, and the last sentence is the one it took.
                if f.index != 0 {
                    assert!(
                        inner.is_empty(),
                        "round {round} size {size} fragment {} over budget {budget} holds sentences: {:?}",
                        f.index, f.text
                    );
                    continue;
                }
                if let Some(&last_inner) = inner.last() {
                    let opener: String =
                        text.chars().skip(start).take(last_inner - start).collect();
                    assert!(
                        opener.trim().chars().count() < MIN_FIRST_FRAGMENT_CHARS,
                        "round {round} size {size}: fragment 0 over budget with an opener of {:?}; text {:?}; fragments {:?}",
                        opener,
                        text,
                        frags.iter().map(|f| f.text.clone()).collect::<Vec<_>>()
                    );
                }
            }
        }
    }
}
