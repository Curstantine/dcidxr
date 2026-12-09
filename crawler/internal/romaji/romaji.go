package romaji

import (
	"strings"
	"sync"
	"unicode"

	"github.com/ikawaha/kagome-dict/ipa"
	"github.com/ikawaha/kagome/v2/tokenizer"
)

var (
	loadTokenizer = sync.OnceValues(func() (*tokenizer.Tokenizer, error) {
		return tokenizer.New(ipa.Dict(), tokenizer.OmitBosEos())
	})
	cache sync.Map
)

// Init initializes the shared goroutine-safe Kagome IPADIC tokenizer.
func Init() error {
	_, err := loadTokenizer()
	return err
}

// ClearCache clears the memoized romaji lookup cache.
func ClearCache() {
	cache.Clear()
}

// HasJapanese returns true if text contains Hiragana, Katakana, Kanji, or Japanese iteration/prolonged marks.
func HasJapanese(text string) bool {
	for _, r := range text {
		if (r >= 0x3040 && r <= 0x309F) || // Hiragana
			(r >= 0x30A0 && r <= 0x30FF) || // Katakana
			(r >= 0x4E00 && r <= 0x9FFF) || // CJK Unified Ideographs
			(r >= 0x3400 && r <= 0x4DBF) || // CJK Extension A
			(r >= 0xFF65 && r <= 0xFF9F) || // Halfwidth Katakana
			r == '々' || r == 'ー' {
			return true
		}
	}
	return false
}

// Romaji memoizes Japanese-to-romaji conversions across goroutines.
func Romaji(text string) (string, error) {
	if !HasJapanese(text) {
		return text, nil
	}
	if cached, ok := cache.Load(text); ok {
		return cached.(string), nil
	}
	converted, err := toRomajiUnchecked(text)
	if err != nil {
		return "", err
	}
	cache.Store(text, converted)
	return converted, nil
}

// RomajiIfJapanese converts text to romaji if it contains Japanese characters,
// returning ("", false, nil) for non-Japanese strings in a single pass.
// When useCache is true, results are memoized in the shared cache.
func RomajiIfJapanese(text string, useCache bool) (string, bool, error) {
	if !HasJapanese(text) {
		return "", false, nil
	}
	if useCache {
		if cached, ok := cache.Load(text); ok {
			return cached.(string), true, nil
		}
	}
	converted, err := toRomajiUnchecked(text)
	if err != nil {
		return "", false, err
	}
	if useCache {
		cache.Store(text, converted)
	}
	return converted, true, nil
}

// ToRomaji converts Japanese text to compact (unspaced) ASCII Hepburn romaji.
func ToRomaji(text string) (string, error) {
	if !HasJapanese(text) {
		return text, nil
	}
	return toRomajiUnchecked(text)
}

func toRomajiUnchecked(text string) (string, error) {
	tokInst, err := loadTokenizer()
	if err != nil {
		return "", err
	}

	tokens := tokInst.Tokenize(text)
	var kanaBuilder strings.Builder
	kanaBuilder.Grow(len(text))

	for _, tok := range tokens {
		reading, ok := tok.Reading()
		if ok && reading != "" && reading != "*" {
			kanaBuilder.WriteString(reading)
		} else {
			kanaBuilder.WriteString(tok.Surface)
		}
	}

	return KanaToRomaji(kanaBuilder.String()), nil
}

var kanaDigraphs = map[string]string{
	"きゃ": "kya", "きゅ": "kyu", "きょ": "kyo",
	"しゃ": "sha", "しゅ": "shu", "しょ": "sho",
	"ちゃ": "cha", "ちゅ": "chu", "ちょ": "cho",
	"にゃ": "nya", "にゅ": "nyu", "にょ": "nyo",
	"ひゃ": "hya", "ひゅ": "hyu", "ひょ": "hyo",
	"みゃ": "mya", "みゅ": "myu", "みょ": "myo",
	"りゃ": "rya", "りゅ": "ryu", "りょ": "ryo",
	"ぎゃ": "gya", "ぎゅ": "gyu", "ぎょ": "gyo",
	"じゃ": "ja", "じゅ": "ju", "じょ": "jo",
	"びゃ": "bya", "びゅ": "byu", "びょ": "byo",
	"ぴゃ": "pya", "ぴゅ": "pyu", "ぴょ": "pyo",
	"ふぁ": "fa", "ふぃ": "fi", "ふぇ": "fe", "ふぉ": "fo",
	"てぃ": "ti", "でぃ": "di",
	"うぃ": "wi", "うぇ": "we", "うぉ": "wo",
	"ゔぁ": "va", "ゔぃ": "vi", "ゔぇ": "ve", "ゔぉ": "vo",
	"しぇ": "she", "ちぇ": "che", "じぇ": "je",
	"でゅ": "dyu", "とぅ": "tu", "どぅ": "du",
	"つぁ": "tsa", "つぃ": "tsi", "つぇ": "tse", "つぉ": "tso",
	"てゅ": "tyu", "ふゅ": "fyu",
}

var kanaMonographs = map[rune]string{
	'あ': "a", 'い': "i", 'う': "u", 'え': "e", 'お': "o",
	'か': "ka", 'き': "ki", 'く': "ku", 'け': "ke", 'こ': "ko",
	'さ': "sa", 'し': "shi", 'す': "su", 'せ': "se", 'そ': "so",
	'た': "ta", 'ち': "chi", 'つ': "tsu", 'て': "te", 'と': "to",
	'な': "na", 'に': "ni", 'ぬ': "nu", 'ね': "ne", 'の': "no",
	'は': "ha", 'ひ': "hi", 'ふ': "fu", 'へ': "he", 'ほ': "ho",
	'ま': "ma", 'み': "mi", 'む': "mu", 'め': "me", 'も': "mo",
	'や': "ya", 'ゆ': "yu", 'よ': "yo",
	'ら': "ra", 'り': "ri", 'る': "ru", 'れ': "re", 'ろ': "ro",
	'わ': "wa", 'を': "wo", 'ん': "n",
	'が': "ga", 'ぎ': "gi", 'ぐ': "gu", 'げ': "ge", 'ご': "go",
	'ざ': "za", 'じ': "ji", 'ず': "zu", 'ぜ': "ze", 'ぞ': "zo",
	'だ': "da", 'ぢ': "ji", 'づ': "zu", 'で': "de", 'ど': "do",
	'ば': "ba", 'び': "bi", 'ぶ': "bu", 'べ': "be", 'ぼ': "bo",
	'ぱ': "pa", 'ぴ': "pi", 'ぷ': "pu", 'ぺ': "pe", 'ぽ': "po",
	'ぁ': "a", 'ぃ': "i", 'ぅ': "u", 'ぇ': "e", 'ぉ': "o",
	'ゃ': "ya", 'ゅ': "yu", 'ょ': "yo",
	'ゔ': "vu",
}

func katakanaToHiragana(s string) []rune {
	runes := make([]rune, 0, len(s))
	for _, r := range s {
		if r >= 0x30A1 && r <= 0x30F6 {
			runes = append(runes, r-0x60)
		} else {
			runes = append(runes, r)
		}
	}
	return runes
}

// KanaToRomaji converts hiragana/katakana to compact Hepburn ASCII romaji.
func KanaToRomaji(text string) string {
	hira := katakanaToHiragana(text)
	var out strings.Builder
	out.Grow(len(text))

	for i := 0; i < len(hira); i++ {
		ch := hira[i]
		if ch == 'ー' {
			continue
		}

		if ch == 'っ' {
			var nextRomaji string
			if i+2 < len(hira) {
				if dg, ok := kanaDigraphs[string(hira[i+1:i+3])]; ok {
					nextRomaji = dg
				}
			}
			if nextRomaji == "" && i+1 < len(hira) {
				nextRomaji = kanaMonographs[hira[i+1]]
			}
			if len(nextRomaji) > 0 && nextRomaji[0] >= 'a' && nextRomaji[0] <= 'z' {
				if nextRomaji[0] == 'c' {
					out.WriteByte('t')
				} else {
					out.WriteByte(nextRomaji[0])
				}
			}
			continue
		}

		if i+1 < len(hira) {
			if dg, ok := kanaDigraphs[string(hira[i:i+2])]; ok {
				out.WriteString(dg)
				i++
				continue
			}
		}

		if mono, ok := kanaMonographs[ch]; ok {
			out.WriteString(mono)
			continue
		}

		// Normalize any leftover fullwidth ASCII to halfwidth
		if ch >= 0xFF01 && ch <= 0xFF5E {
			out.WriteRune(unicode.ToLower(ch - 0xFEE0))
			continue
		}

		out.WriteRune(ch)
	}

	return strings.ToLower(out.String())
}
