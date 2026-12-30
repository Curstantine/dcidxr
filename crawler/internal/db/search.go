package db

import (
	"strings"

	"github.com/Curstantine/dcidxr/crawler/internal/romaji"
)

// WeightedSearchFields holds precomputed original and romaji strings for A/B/C/D weights.
type WeightedSearchFields struct {
	AText   string
	ARomaji string
	BText   string
	BRomaji string
	CText   string
	CRomaji string
	DText   string
	DRomaji string
}

// WeightedSearchColumns holds column slices for bulk unnest search_vector upserts.
type WeightedSearchColumns struct {
	AText   []string
	ARomaji []string
	BText   []string
	BRomaji []string
	CText   []string
	CRomaji []string
	DText   []string
	DRomaji []string
}

func NewWeightedSearchColumns(n int) WeightedSearchColumns {
	return WeightedSearchColumns{
		AText:   make([]string, n),
		ARomaji: make([]string, n),
		BText:   make([]string, n),
		BRomaji: make([]string, n),
		CText:   make([]string, n),
		CRomaji: make([]string, n),
		DText:   make([]string, n),
		DRomaji: make([]string, n),
	}
}

func (c WeightedSearchColumns) Set(i int, f WeightedSearchFields) {
	c.AText[i] = f.AText
	c.ARomaji[i] = f.ARomaji
	c.BText[i] = f.BText
	c.BRomaji[i] = f.BRomaji
	c.CText[i] = f.CText
	c.CRomaji[i] = f.CRomaji
	c.DText[i] = f.DText
	c.DRomaji[i] = f.DRomaji
}

func weightedSearchFieldExpr(col, weight string) string {
	return "setweight(CASE WHEN strpos(" + col + ", '.') > 0 OR strpos(" + col + ", '_') > 0 " +
		"THEN to_tsvector('simple', " + col + ") || to_tsvector('simple', regexp_replace(" + col + ", '[._]+', ' ', 'g')) " +
		"ELSE to_tsvector('simple', " + col + ") END, '" + weight + "')"
}

// SearchVectorSQLExprPrefix builds a PostgreSQL tsvector expression for an unnest table alias.
// Using to_tsvector('simple', ”) produces an empty tsvector which is an identity under ||.
// Text fields also index a copy with '.' and '_' replaced by spaces so joined tokens like "sync.art" match "sync" and "art".
func SearchVectorSQLExprPrefix(alias string) string {
	p := alias + "."
	return weightedSearchFieldExpr(p+"a_text", "A") + " || " +
		"setweight(to_tsvector('simple', " + p + "a_romaji), 'A') || " +
		weightedSearchFieldExpr(p+"b_text", "B") + " || " +
		"setweight(to_tsvector('simple', " + p + "b_romaji), 'B') || " +
		weightedSearchFieldExpr(p+"c_text", "C") + " || " +
		"setweight(to_tsvector('simple', " + p + "c_romaji), 'C')"
}

// SearchVectorSQLExprPrefix4 builds a 4-weight (A/B/C/D) PostgreSQL tsvector expression for an unnest table alias.
func SearchVectorSQLExprPrefix4(alias string) string {
	p := alias + "."
	return SearchVectorSQLExprPrefix(alias) + " || " +
		weightedSearchFieldExpr(p+"d_text", "D") + " || " +
		"setweight(to_tsvector('simple', " + p + "d_romaji), 'D')"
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

// NonEmptyStrings returns the dereferenced non-empty strings from ptrs, preserving order.
func NonEmptyStrings(ptrs ...*string) []string {
	var out []string
	for _, p := range ptrs {
		if p != nil && *p != "" {
			out = append(out, *p)
		}
	}
	return out
}

// PrepareReleaseSearchVector builds 4-weight search fields for release-shaped rows
// (title=A, artist=B, event=C, catalog/genre/notes=D).
func PrepareReleaseSearchVector(title string, artist, event, catalog, genre, notes *string) (WeightedSearchFields, error) {
	return PrepareWeightedSearchVector4(
		[]string{title},
		NonEmptyStrings(artist),
		NonEmptyStrings(event),
		NonEmptyStrings(catalog, genre, notes),
	)
}

func PrepareWeightedSearchVector(a, b, c []string) (WeightedSearchFields, error) {
	return PrepareWeightedSearchVector4(a, b, c, nil)
}

func PrepareWeightedSearchVector4(a, b, c, d []string) (WeightedSearchFields, error) {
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
	dText, dRom, err := toSearchTextAndRomaji(d, false)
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
		DText:   dText,
		DRomaji: dRom,
	}, nil
}
