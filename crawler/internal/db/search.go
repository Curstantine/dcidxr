package db

import (
	"strings"

	"github.com/Curstantine/dcidxr/crawler/internal/romaji"
)

// WeightedSearchFields holds precomputed original and romaji strings for A/B/C weights.
type WeightedSearchFields struct {
	AText   string
	ARomaji string
	BText   string
	BRomaji string
	CText   string
	CRomaji string
}

// WeightedSearchColumns holds column slices for bulk unnest search_vector upserts.
type WeightedSearchColumns struct {
	AText   []string
	ARomaji []string
	BText   []string
	BRomaji []string
	CText   []string
	CRomaji []string
}

func NewWeightedSearchColumns(n int) WeightedSearchColumns {
	return WeightedSearchColumns{
		AText:   make([]string, n),
		ARomaji: make([]string, n),
		BText:   make([]string, n),
		BRomaji: make([]string, n),
		CText:   make([]string, n),
		CRomaji: make([]string, n),
	}
}

func (c WeightedSearchColumns) Set(i int, f WeightedSearchFields) {
	c.AText[i] = f.AText
	c.ARomaji[i] = f.ARomaji
	c.BText[i] = f.BText
	c.BRomaji[i] = f.BRomaji
	c.CText[i] = f.CText
	c.CRomaji[i] = f.CRomaji
}

// SearchVectorSQLExprPrefix builds a PostgreSQL tsvector expression for an unnest table alias.
// Using to_tsvector('simple', ”) produces an empty tsvector which is an identity under ||.
func SearchVectorSQLExprPrefix(alias string) string {
	p := alias + "."
	return "setweight(to_tsvector('simple', " + p + "a_text), 'A') || " +
		"setweight(to_tsvector('simple', " + p + "a_romaji), 'A') || " +
		"setweight(to_tsvector('simple', " + p + "b_text), 'B') || " +
		"setweight(to_tsvector('simple', " + p + "b_romaji), 'B') || " +
		"setweight(to_tsvector('simple', " + p + "c_text), 'C') || " +
		"setweight(to_tsvector('simple', " + p + "c_romaji), 'C')"
}

func toSearchTextAndRomaji(inputs []string, useCache bool) (string, string, error) {
	if len(inputs) == 0 {
		return "", "", nil
	}
	seen := make(map[string]struct{}, len(inputs))
	unique := make([]string, 0, len(inputs))
	for _, s := range inputs {
		if s == "" {
			continue
		}
		if _, ok := seen[s]; ok {
			continue
		}
		seen[s] = struct{}{}
		unique = append(unique, s)
	}
	if len(unique) == 0 {
		return "", "", nil
	}

	var romajiParts []string
	for _, s := range unique {
		r, ok, err := romaji.RomajiIfJapanese(s, useCache)
		if err != nil {
			return "", "", err
		}
		if ok && r != "" {
			romajiParts = append(romajiParts, r)
		}
	}

	text := strings.Join(unique, " ")
	rom := strings.Join(romajiParts, " ")
	if rom == text {
		rom = ""
	}
	return text, rom, nil
}

func PrepareWeightedSearchVector(a, b, c []string) (WeightedSearchFields, error) {
	aText, aRom, err := toSearchTextAndRomaji(a, true)
	if err != nil {
		return WeightedSearchFields{}, err
	}
	bText, bRom, err := toSearchTextAndRomaji(b, true)
	if err != nil {
		return WeightedSearchFields{}, err
	}
	cText, cRom, err := toSearchTextAndRomaji(c, false)
	if err != nil {
		return WeightedSearchFields{}, err
	}
	return WeightedSearchFields{
		AText:   aText,
		ARomaji: aRom,
		BText:   bText,
		BRomaji: bRom,
		CText:   cText,
		CRomaji: cRom,
	}, nil
}
