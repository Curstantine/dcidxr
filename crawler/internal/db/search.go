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

// SearchVectorSQLExpr builds a PostgreSQL tsvector expression from 6 column/parameter references.
// Using to_tsvector('simple', ”) produces an empty tsvector which is an identity under ||.
func SearchVectorSQLExpr(aText, aRomaji, bText, bRomaji, cText, cRomaji string) string {
	return "setweight(to_tsvector('simple', " + aText + "), 'A') || " +
		"setweight(to_tsvector('simple', " + aRomaji + "), 'A') || " +
		"setweight(to_tsvector('simple', " + bText + "), 'B') || " +
		"setweight(to_tsvector('simple', " + bRomaji + "), 'B') || " +
		"setweight(to_tsvector('simple', " + cText + "), 'C') || " +
		"setweight(to_tsvector('simple', " + cRomaji + "), 'C')"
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
