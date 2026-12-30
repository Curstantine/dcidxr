package romaji

import (
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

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

// hasJapanese returns true if text contains Hiragana, Katakana, Kanji, or Japanese iteration/prolonged marks.
func hasJapanese(text string) bool {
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

// RomajiIfJapanese converts text to romaji if it contains Japanese characters,
// returning ("", false, nil) for non-Japanese strings in a single pass.
// When useCache is true, results are memoized in the shared cache.
func RomajiIfJapanese(text string, useCache bool) (string, bool, error) {
	if !hasJapanese(text) {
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

	return kanaToRomaji(kanaBuilder.String()), nil
}

var kanaDigraphs = map[[2]rune]string{
	{'き', 'ゃ'}: "kya", {'き', 'ゅ'}: "kyu", {'き', 'ょ'}: "kyo",
	{'し', 'ゃ'}: "sha", {'し', 'ゅ'}: "shu", {'し', 'ょ'}: "sho",
	{'ち', 'ゃ'}: "cha", {'ち', 'ゅ'}: "chu", {'ち', 'ょ'}: "cho",
	{'に', 'ゃ'}: "nya", {'に', 'ゅ'}: "nyu", {'に', 'ょ'}: "nyo",
	{'ひ', 'ゃ'}: "hya", {'ひ', 'ゅ'}: "hyu", {'ひ', 'ょ'}: "hyo",
	{'み', 'ゃ'}: "mya", {'み', 'ゅ'}: "myu", {'み', 'ょ'}: "myo",
	{'り', 'ゃ'}: "rya", {'り', 'ゅ'}: "ryu", {'り', 'ょ'}: "ryo",
	{'ぎ', 'ゃ'}: "gya", {'ぎ', 'ゅ'}: "gyu", {'ぎ', 'ょ'}: "gyo",
	{'じ', 'ゃ'}: "ja", {'じ', 'ゅ'}: "ju", {'じ', 'ょ'}: "jo",
	{'び', 'ゃ'}: "bya", {'び', 'ゅ'}: "byu", {'び', 'ょ'}: "byo",
	{'ぴ', 'ゃ'}: "pya", {'ぴ', 'ゅ'}: "pyu", {'ぴ', 'ょ'}: "pyo",
	{'ふ', 'ぁ'}: "fa", {'ふ', 'ぃ'}: "fi", {'ふ', 'ぇ'}: "fe", {'ふ', 'ぉ'}: "fo",
	{'て', 'ぃ'}: "ti", {'で', 'ぃ'}: "di",
	{'う', 'ぃ'}: "wi", {'う', 'ぇ'}: "we", {'う', 'ぉ'}: "wo",
	{'ゔ', 'ぁ'}: "va", {'ゔ', 'ぃ'}: "vi", {'ゔ', 'ぇ'}: "ve", {'ゔ', 'ぉ'}: "vo",
	{'し', 'ぇ'}: "she", {'ち', 'ぇ'}: "che", {'じ', 'ぇ'}: "je",
	{'で', 'ゅ'}: "dyu", {'と', 'ぅ'}: "tu", {'ど', 'ぅ'}: "du",
	{'つ', 'ぁ'}: "tsa", {'つ', 'ぃ'}: "tsi", {'つ', 'ぇ'}: "tse", {'つ', 'ぉ'}: "tso",
	{'て', 'ゅ'}: "tyu", {'ふ', 'ゅ'}: "fyu",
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
	runes := make([]rune, 0, utf8.RuneCountInString(s))
	for _, r := range s {
		if r >= 0x30A1 && r <= 0x30F6 {
			runes = append(runes, r-0x60)
		} else {
			runes = append(runes, r)
		}
	}
	return runes
}

// kanaToRomaji converts hiragana/katakana to compact Hepburn ASCII romaji.
func kanaToRomaji(text string) string {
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
				if dg, ok := kanaDigraphs[[2]rune{hira[i+1], hira[i+2]}]; ok {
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
			if dg, ok := kanaDigraphs[[2]rune{ch, hira[i+1]}]; ok {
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
