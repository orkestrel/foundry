# Markdown

> A types-first markdown layer over `@orkestrel/html`: a linear-time scanner that parses
> GitHub-Flavored Markdown into a typed AST, a stateful `Markdown` workspace that queries,
> rewrites, folds, and streams that AST, and standalone projections that carry it out to
> sanitized HTML or canonical markdown source and carry an HTML AST back in.

One parse is the whole contract: every later output is a projection of the AST it produced, never a second read of the source. `parseMarkdown` runs a block phase (headings / paragraphs / lists / GFM tables / fenced code / blockquotes / thematic breaks) then an inline phase (emphasis / struck text / inline code / links / images / hard breaks) over each block's text, and returns a render-agnostic `MarkdownDocument` — a discriminated union of node values keyed by `element` (the axis that varies: never `kind` / `type`). The AST itself is the primary contract — render-agnostic and exhaustively testable — with a from-unknown validation surface (`isInlineNode` / `isBlockNode` / `isMarkdownNode` / `isMarkdownDocument`) for when an AST arrives from outside `parseMarkdown` (a deserialized document, a value crossing a process/RPC boundary). Source: [`src/core`](../src/core). Surfaced through the `@src/core` barrel.

**Each conversion direction lives here**, because what an HTML subtree becomes in markdown — and what a markdown node becomes in HTML — is markdown-format knowledge, not HTML knowledge. `@orkestrel/html` owns the HTML AST, its total parser, its canonical serializer, and its sanitize floor; this package owns the two projections across the boundary and never asks html to know a markdown word. Outbound: `markdownToHTML` projects a `MarkdownNode` onto html's AST, `renderMarkdownHTML` composes that projection with html's sanitizer and serializer into one sanitized string, and `renderMarkdown` writes canonical markdown source instead (§ [`renderMarkdown` round-trip](#rendermarkdown-round-trip)). Inbound: `htmlToMarkdown` folds an html `HTMLNode` back down to a `MarkdownDocument` (§ [`htmlToMarkdown` projection](#htmltomarkdown-projection)). None of them assumes its input came from a trusted parse, and none of them throws: malformed markdown degrades to literal text, while at the outbound depth cap value-bearing nodes degrade to text and structural nodes degrade to nothing; the inbound trip inherits html's own cap rather than exhausting the call stack (no ReDoS, no stack overflow).

## Surface

### Types

The full node shape and workspace contract, from [`types.ts`](../src/core/types.ts). `element` is the discriminant every node carries; block nodes carry document structure, inline nodes carry the inline content of a heading / paragraph / list item / table cell. `MarkdownInterface`'s call-signature members are documented under [`## Methods`](#methods).

| Name                            | Kind      | Signature                                                                                                                                                | Summary                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TableAlign`                    | type      | `'left' \| 'right' \| 'center'`                                                                                                                          | Names the horizontal alignment of a GFM table column, as declared by its delimiter row (`:---` left, `---:` right, `:---:` center). A bare `---` delimiter is represented by `null` in `TableNode.align`: the positional array requires one entry per column, JSON cannot carry `undefined` in an array, and the bare delimiter is an explicit no-alignment marker rather than an omitted value. |
| `ListItemMatch`                 | interface | `{ ordered, start, content, indent, marker }`                                                                                                            | Represents the parsed parts of a single list-item line — the value the block phase's list detector returns for a `-` / `*` / `+` bullet or a `1.` / `1)` ordinal line.                                                                                                                                                                                                                           |
| `HeadingMatch`                  | interface | `{ level, text, offset }`                                                                                                                                | Represents the parsed parts of a single ATX heading line — the value the block phase's heading detector returns for a `#` … `######` line.                                                                                                                                                                                                                                                       |
| `FenceMatch`                    | interface | `{ marker, lang, meta }`                                                                                                                                 | Represents the parsed parts of a fenced-code opening line — the value the block phase's fence detector returns for a \`\`\`\` \`\`\` \`\`\`\` or \`~~~\` opener.                                                                                                                                                                                                                                 |
| `FenceBlock`                    | interface | `{ language?, text }`                                                                                                                                    | Represents one parsed whole-input fenced code block and its optional language tag.                                                                                                                                                                                                                                                                                                               |
| `HTMLBlockCondition`            | type      | `'literal' \| 'comment' \| 'instruction' \| 'declaration' \| 'cdata' \| 'block' \| 'complete'`                                                           | Names the start condition of an HTML block, in the order of CommonMark 0.31.2 section 4.6.                                                                                                                                                                                                                                                                                                       |
| `CodeSpanMatch`                 | interface | `{ value, end }`                                                                                                                                         | Represents the located extent of one inline code span — the value the inline phase's code scanner returns for a matched backtick run.                                                                                                                                                                                                                                                            |
| `LinkResource`                  | interface | `{ href, title? }`                                                                                                                                       | Represents the resolved address and title of a link, an image, or a definition.                                                                                                                                                                                                                                                                                                                  |
| `LinkPartMatch`                 | interface | `{ value, end }`                                                                                                                                         | Represents one read part of a link — a destination, a title, or a label.                                                                                                                                                                                                                                                                                                                         |
| `LinkResourceMatch`             | interface | `{ end }`                                                                                                                                                | Represents a link resource and the source offset where it ends.                                                                                                                                                                                                                                                                                                                                  |
| `LinkDefinition`                | interface | `{ label }`                                                                                                                                              | Represents one link reference definition read from the start of a text.                                                                                                                                                                                                                                                                                                                          |
| `InlineBounds`                  | interface | `{ codes, links, tags, addresses }`                                                                                                                      | Represents every construct of one inline window that binds tighter than emphasis, by start index.                                                                                                                                                                                                                                                                                                |
| `TaskMarkerMatch`               | interface | `{ checked, end }`                                                                                                                                       | Represents the marker of a task item read from the start of a paragraph.                                                                                                                                                                                                                                                                                                                         |
| `AddressCandidate`              | interface | `{ index, from }`                                                                                                                                        | Represents one place where a bare address can stand inside open brackets.                                                                                                                                                                                                                                                                                                                        |
| `LinkBounds`                    | interface | `{ close }`                                                                                                                                              | Represents the located syntax bounds and the resource of one link, image, autolink, or bare address — the value the inline phase's link locators return.                                                                                                                                                                                                                                         |
| `EmphasisBounds`                | interface | `{ strong, open, close, end }`                                                                                                                           | Represents the located content and syntax bounds of one emphasis or struck run — the value the inline phase's emphasis locator returns for a matched marker run.                                                                                                                                                                                                                                 |
| `LinkScan`                      | interface | `{ node, end }`                                                                                                                                          | Represents the scanned result of one `[text](href)` link — the node the inline phase's link scanner built from `LinkBounds` and where the scan resumes.                                                                                                                                                                                                                                          |
| `EmphasisScan`                  | interface | `{ node, end }`                                                                                                                                          | Represents the scanned result of one emphasis run — the node the inline phase's emphasis scanner built from `EmphasisBounds` and where the scan resumes.                                                                                                                                                                                                                                         |
| `TableCollection`               | interface | `{ node, next }`                                                                                                                                         | Represents the result of collecting one GFM table — the node the construct scanner built and where the block phase resumes.                                                                                                                                                                                                                                                                      |
| `ListCollection`                | interface | `{ node, next }`                                                                                                                                         | Represents the result of collecting one list — the node the construct scanner built and where the block phase resumes.                                                                                                                                                                                                                                                                           |
| `MarkdownSpan`                  | interface | `{ start, end }`                                                                                                                                         | Addresses a half-open region of the original markdown string, in UTF-16 code units — `start` inclusive, `end` exclusive. The provenance a parse records for a node and `MarkdownInterface.span` reads back.                                                                                                                                                                                      |
| `MarkdownSegment`               | interface | `{ offset, start, end }`                                                                                                                                 | Maps one run of a `MarkdownSource` back to the region of the original markdown string it was taken from.                                                                                                                                                                                                                                                                                         |
| `MarkdownSource`                | interface | `{ text, segments }`                                                                                                                                     | Pairs a piece of derived markdown text with the runs mapping it back to the original string — what `splitLines` returns per line, so every phase downstream of it keeps original coordinates instead of reconstructing them from node values.                                                                                                                                                    |
| `TextRun`                       | interface | `{ element, value }`                                                                                                                                     | Represents a run of plain text — the leaf inline node. `value` is the decoded text with markdown escapes (`\*`, `\_`, …) already resolved to their literal characters; html's text encoder escapes `&`, `<`, `>` on the way out; `"` and `'` stay literal in character data.                                                                                                                     |
| `StrikeNode`                    | interface | `{ element, children }`                                                                                                                                  | Represents struck inline content — `~struck~` or `~~struck~~`, rendered as a `del` element. `children` are the nested inline nodes.                                                                                                                                                                                                                                                              |
| `EmphasisNode`                  | interface | `{ element, strong, children }`                                                                                                                          | Represents emphasized inline content — `*italic*` / `_italic_` (`strong: false`) or `**bold**` / `__bold__` (`strong: true`). `children` are the nested inline nodes, so emphasis composes (a `**bold _and italic_**` is a strong node wrapping a text node and an emphasis node).                                                                                                               |
| `CodeSpanNode`                  | interface | `{ element, value }`                                                                                                                                     | Represents an inline code span — \`\` \`code\` \`\`. \`value\` is the verbatim span text; no inner markdown is parsed (code is literal), and the renderer HTML-escapes it inside a \`<code>\` element.                                                                                                                                                                                           |
| `LineBreakNode`                 | interface | `{ element }`                                                                                                                                            | Represents a GFM hard line break — two or more trailing spaces before a newline in markdown source, a `br` element in HTML.                                                                                                                                                                                                                                                                      |
| `LinkNode`                      | interface | `{ element, href, title?, children }`                                                                                                                    | Represents an inline link — `[text](href)`. `children` are the inline nodes of the link text. At render, html's floor removes a refused `href` attribute and the link keeps its text; `htmlToMarkdown` instead stores a refused destination as `''`.                                                                                                                                             |
| `ImageNode`                     | interface | `{ element, src, title?, children }`                                                                                                                     | Represents an inline image — `![alt](src)`. `children` are the inline nodes of the alternative content and `src` is the image destination.                                                                                                                                                                                                                                                       |
| `HTMLTagNode`                   | interface | `{ element, value }`                                                                                                                                     | Represents one raw HTML tag, comment, processing instruction, declaration, or CDATA section inside inline content. A start tag and its end tag are two nodes with the content between them.                                                                                                                                                                                                      |
| `InlineNode`                    | type      | `TextRun \| EmphasisNode \| StrikeNode \| CodeSpanNode \| LineBreakNode \| LinkNode \| ImageNode \| HTMLTagNode`                                         | Represents a node that can appear inside inline content (a heading / paragraph / cell / list item / link text).                                                                                                                                                                                                                                                                                  |
| `HeadingNode`                   | interface | `{ element, level, children }`                                                                                                                           | Represents an ATX heading — `#` … `######`. `level` is 1–6 (the number of leading `#`), `children` the inline content of the heading text.                                                                                                                                                                                                                                                       |
| `ParagraphNode`                 | interface | `{ element, children }`                                                                                                                                  | Represents a paragraph — a run of non-blank lines that is not another block; `children` its inline content.                                                                                                                                                                                                                                                                                      |
| `ListItemNode`                  | interface | `{ element, checked?, children }`                                                                                                                        | Represents one item of a `ListNode` — `children` the block content of the item (typically one paragraph, plus any nested list).                                                                                                                                                                                                                                                                  |
| `ListNode`                      | interface | `{ element, ordered, start, loose?, items }`                                                                                                             | Represents a list — bulleted (`-` / `*` / `+`, `ordered: false`) or numbered (`1.` / `1)`, `ordered: true`). `start` is the first ordinal of an ordered list (usually `1`). Nesting is expressed by a `ListNode` appearing in a `ListItemNode`'s `children`.                                                                                                                                     |
| `TableNode`                     | interface | `{ element, header, rows, align }`                                                                                                                       | Represents a GFM table — `header` the inline content of each header cell, `rows` the body rows (each a list of cells, each cell inline content), `align` the per-column alignment from the delimiter row. A short body row is padded with empty cells; an over-long one is truncated to the header's column count.                                                                               |
| `CodeBlockNode`                 | interface | `{ element, lang?, meta?, code }`                                                                                                                        | Represents a fenced code block — \`\`\`\` \`\`\`lang \`\`\`\`. \`code\` is the verbatim block content (no inner markdown; the closing fence and the trailing newline are stripped), \`lang\` the info-string language tag (the first word after the opening fence), and \`meta\` the rest of the info string; each is absent when the info string holds none.                                    |
| `BlockquoteNode`                | interface | `{ element, children }`                                                                                                                                  | Represents a blockquote — `>`-prefixed lines; `children` the block content parsed from the de-quoted lines (so quotes nest).                                                                                                                                                                                                                                                                     |
| `ThematicBreakNode`             | interface | `{ element }`                                                                                                                                            | Represents a thematic break — a horizontal rule (`---` / `***` / `___` on its own line).                                                                                                                                                                                                                                                                                                         |
| `DefinitionNode`                | interface | `{ element, label, href, title? }`                                                                                                                       | Represents a link reference definition — `[label]: href "title"`. A repeated label keeps its node, and the first definition of a label resolves every reference to it.                                                                                                                                                                                                                           |
| `HTMLBlockNode`                 | interface | `{ element, value }`                                                                                                                                     | Represents a raw HTML block. A start tag and its end tag can stand in two blocks with Markdown blocks between them.                                                                                                                                                                                                                                                                              |
| `BlockNode`                     | type      | `HeadingNode \| ParagraphNode \| ListNode \| TableNode \| CodeBlockNode \| BlockquoteNode \| ThematicBreakNode \| DefinitionNode \| HTMLBlockNode`       | Represents a node that can appear at the block level of a document (or inside a list item / blockquote).                                                                                                                                                                                                                                                                                         |
| `MarkdownDocument`              | interface | `{ element, children }`                                                                                                                                  | Represents the root of a parsed markdown AST — the ordered block children of the whole document. The value `MarkdownInterface.document` holds.                                                                                                                                                                                                                                                   |
| `MarkdownNode`                  | type      | `MarkdownDocument \| BlockNode \| ListItemNode \| InlineNode`                                                                                            | Represents any node in a markdown AST — the `MarkdownDocument` root, a `BlockNode`, a `ListItemNode`, or an `InlineNode`. The exhaustive set every projection's `switch` covers.                                                                                                                                                                                                                 |
| `MarkdownCell`                  | interface | `{ align, inlines }`                                                                                                                                     | Represents one projected table cell — the inline content and alignment of a `th` / `td`.                                                                                                                                                                                                                                                                                                         |
| `MarkdownProjection`            | interface | `{ blocks, inlines, text, cells, rows, slots?, spaced? }`                                                                                                | Represents what one HTML node projects to on the way to markdown — the fold value `htmlToMarkdown` carries up the AST.                                                                                                                                                                                                                                                                           |
| `MarkdownHandler<TNode, T>`     | type      | `(node: TNode, children: readonly T[]) => T`                                                                                                             | Represents a fold handler for one AST element — receives the node and its children already folded to `T`, and produces the node's own `T`. The building block of a `MarkdownHandlerMap` catamorphism table.                                                                                                                                                                                      |
| `MarkdownHandlerMap<T>`         | interface | `{ document, heading, paragraph, rule, blockquote, fence, list, entry, table, definition, html, text, emphasis, strike, code, break, link, image, tag }` | Represents the total catamorphism table for `MarkdownInterface.fold` — one `MarkdownHandler` per AST element, keyed by its `element` discriminant. Every key is required: a fold is total over the AST, so there is no element it can skip.                                                                                                                                                      |
| `MarkdownRewriteHandler`        | type      | `(node: MarkdownNode) => MarkdownNode`                                                                                                                   | Represents a copy-on-write node rewrite applied bottom-up by `MarkdownInterface.map` — receives one node (its own children already rewritten) and returns its replacement (the same node, unchanged, or a new node).                                                                                                                                                                             |
| `MarkdownParseResult`           | type      | `readonly [ document: MarkdownDocument, spans: ReadonlyMap<MarkdownNode, MarkdownSpan> ]`                                                                | Pairs a parsed document with the `MarkdownSpan` of each of its nodes — what `parseMarkdownProvenance` returns, and what `parseMarkdown` projects the document out of.                                                                                                                                                                                                                            |
| `MarkdownDerivation<T>`         | type      | `readonly [ value: T, derivations: ReadonlyMap<MarkdownNode, MarkdownNode \| undefined> ]`                                                               | Pairs a rewritten value with the input node each rewritten node was produced from — what `rewriteMarkdownDocument` returns, so provenance survives a rewrite instead of ending at it. `T` is the rewritten value: the document for a whole-document rewrite.                                                                                                                                     |
| `MarkdownInterface`             | interface | `{ document, walk(), find(), filter(), span(), map(), reduce(), fold(), stream() }`                                                                      | Represents a stateful, parsed markdown document: the typed `MarkdownDocument` AST plus the query, rewrite, and fold operations over it.                                                                                                                                                                                                                                                          |
| `MarkdownLineIteratorInterface` | interface | `{ value, next() }`                                                                                                                                      | Declares a borrowed one-line-lookahead cursor over a block parse's line indices, exposing the unconsumed `value` property beside standard iterator stepping through the `next` method.                                                                                                                                                                                                           |

| Name                  | Kind      | Signature                                                                                                                                                  | Summary                                                                                                                                                                                                   |
| --------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MarkdownInlineScan`  | interface | `{ node, end }`                                                                                                                                            | Represents an inline construct and the source offset where scanning resumes.                                                                                                                              |
| `ListDelimiter`       | type      | `'-' \| '*' \| '+' \| '.' \| ')'`                                                                                                                          | Names the exact marker character that opened a list block (`-`, `*`, `+` for unordered bullets; `.` or `)` for ordered numerals) so adjacent lists with distinct delimiters split cleanly per CommonMark. |
| `OutlineFormat`       | type      | `'bullet' \| 'decimal' \| 'lowerAlpha' \| 'upperAlpha' \| 'lowerRoman' \| 'upperRoman'`                                                                    | Names the numbering or bullet system of an extracted outline marker (`OutlineMarker`).                                                                                                                    |
| `OutlineDelimiter`    | type      | `'-' \| '*' \| '+' \| '•' \| '.' \| ')' \| '()' \| '[]'`                                                                                                   | Names the punctuation wrapper or bullet character of an extracted outline marker.                                                                                                                         |
| `OutlineMarker`       | interface | `{ text, format, delimiter, ordinal?, indent, span }`                                                                                                      | Represents one syntactic outline marker stripped from the start of a line alongside its visual indent, format, delimiter, optional numeric ordinal, and original UTF-16 span.                             |
| `LayoutTableFormat`   | type      | `'pipe' \| 'whitespace' \| 'comma' \| 'tab' \| 'semicolon'`                                                                                                | Names how a `LayoutTable` was delimited in source text (`pipe`, `whitespace`-aligned, `comma`, `tab`, or `semicolon`-separated columns).                                                                  |
| `LayoutPairDirection` | type      | `'forward' \| 'rotated'`                                                                                                                                   | Names whether a `LayoutPair` placed its label before its separator (`forward`) or its value before `--` (`rotated`).                                                                                      |
| `LayoutOptions`       | interface | `{ tab? }`                                                                                                                                                 | Configures plain-text and PDF layout parsing (`parseLayout` and `parseLayoutProvenance`).                                                                                                                 |
| `LayoutSection`       | interface | `{ structure, level, marker?, title, children }`                                                                                                           | Represents a section heading or document division (`Part` header, ATX/Setext heading, or numbered header) together with the hierarchical body blocks nested under it.                                     |
| `LayoutOutlineEntry`  | interface | `{ structure, marker, content, children }`                                                                                                                 | Represents one entry inside a hierarchical `LayoutOutline`, carrying its separated `OutlineMarker`, its unwrapped `content`, and any nested child blocks.                                                 |
| `LayoutOutline`       | interface | `{ structure, format, delimiter, entries }`                                                                                                                | Represents a contiguous outline run sharing one marker `format` and `delimiter`.                                                                                                                          |
| `LayoutTable`         | interface | `{ structure, format, header, rows, align }`                                                                                                               | Represents a delimited (`pipe`, `comma`, `tab`, `semicolon`) or `whitespace`-aligned multi-column table in a plain-text or PDF layout.                                                                    |
| `LayoutCard`          | interface | `{ structure, label, value }`                                                                                                                              | Represents a standalone blank-line-delimited label-above-value card block.                                                                                                                                |
| `LayoutPair`          | interface | `{ structure, direction, label, value }`                                                                                                                   | Represents an explicit inline key-value line (`label: value`, `label :: value`, `[label] => value`, or `value -- label`).                                                                                 |
| `LayoutStackedEntry`  | interface | `{ label, value }`                                                                                                                                         | Pairs one extracted stacked column label with its aligned vertical value.                                                                                                                                 |
| `LayoutStacked`       | interface | `{ structure, entries, interrupted }`                                                                                                                      | Represents a vertical stacked column block where short label lines precede aligned value lines.                                                                                                           |
| `LayoutParagraph`     | interface | `{ structure, source }`                                                                                                                                    | Represents an unwrapped flowing paragraph (hyphenation and wrapped continuations joined with original UTF-16 `MarkdownSegment` provenance preserved).                                                     |
| `LayoutCode`          | interface | `{ structure, lang?, source }`                                                                                                                             | Represents a verbatim fenced or indented code block preserved without unwrapping.                                                                                                                         |
| `LayoutQuote`         | interface | `{ structure, children }`                                                                                                                                  | Represents a blockquote region in a layout document, wrapping nested parsed `LayoutNode` blocks.                                                                                                          |
| `LayoutRule`          | interface | `{ structure }`                                                                                                                                            | Represents a horizontal thematic break dividing layout sections.                                                                                                                                          |
| `LayoutNode`          | type      | `LayoutSection \| LayoutOutline \| LayoutTable \| LayoutCard \| LayoutPair \| LayoutStacked \| LayoutParagraph \| LayoutCode \| LayoutQuote \| LayoutRule` | Represents any block node in a parsed `LayoutDocument`, discriminated by `structure`.                                                                                                                     |
| `LayoutDocument`      | interface | `{ structure, children }`                                                                                                                                  | Represents the root of a parsed plain-text or PDF layout document.                                                                                                                                        |
| `LayoutTreeNode`      | type      | `LayoutDocument \| LayoutNode \| LayoutOutlineEntry`                                                                                                       | Represents any node stored inside a `LayoutDocument` AST that carries UTF-16 provenance.                                                                                                                  |
| `LayoutParseResult`   | type      | `readonly [ document: LayoutDocument, spans: ReadonlyMap<LayoutTreeNode, MarkdownSpan> ]`                                                                  | Pairs a parsed `LayoutDocument` with the exact UTF-16 `MarkdownSpan` of every node in it.                                                                                                                 |
| `CSVLayoutOptions`    | interface | `{ delimiter?, quote?, escape?, trim? }`                                                                                                                   | Configures `parseCSVLayout` — delimited input delimiter, quoting, escaping, and trimming.                                                                                                                 |
| `CSVLayoutResult`     | interface | `{ table, spans, quarantined, faults }`                                                                                                                    | Pairs a parsed delimited `LayoutTable` with its UTF-16 provenance map and row-level quarantine counts.                                                                                                    |

### Constants

From [`constants.ts`](../src/core/constants.ts).

| Name                        | Kind  | Signature                                     | Summary                                                                                                                                                                                                                                                     |
| --------------------------- | ----- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EMPTY_PROJECTION`          | const | `MarkdownProjection`                          | Holds the frozen empty HTML-to-markdown projection from which projection factories default every absent field.                                                                                                                                              |
| `MARKDOWN_MAX_DEPTH`        | const | `64`                                          | Caps recursive blockquote and nested list depth when parsing markdown and layout blocks.                                                                                                                                                                    |
| `MARKDOWN_ENTITY_PATTERN`   | const | `RegExp`                                      | Matches a decimal, hexadecimal, or named character reference anywhere in a text.                                                                                                                                                                            |
| `MARKDOWN_ESCAPE_PATTERN`   | const | `RegExp`                                      | Matches every backslash pair and every character reference in a text.                                                                                                                                                                                       |
| `DEFAULT_LAYOUT_TAB`        | const | `4`                                           | Defines the default column tab-stop width used when expanding leading indentation.                                                                                                                                                                          |
| `LAYOUT_GUTTER_PATTERN`     | const | `RegExp`                                      | Matches an inner run of at least two spaces or tabs between visible characters.                                                                                                                                                                             |
| `LAYOUT_OPERATOR_PATTERN`   | const | `RegExp`                                      | Matches a whitespace-delimited equals sign, dash, or arrow.                                                                                                                                                                                                 |
| `LAYOUT_QUANTITY_PATTERN`   | const | `RegExp`                                      | Matches text that opens with a number after optional parentheses, a sign, and a currency symbol.                                                                                                                                                            |
| `LAYOUT_NUMERAL_PATTERN`    | const | `RegExp`                                      | Matches text that opens with a number after an optional sign and currency symbol.                                                                                                                                                                           |
| `LAYOUT_BYLINE_PATTERN`     | const | `RegExp`                                      | Matches a prepositional attribution clause whose opening word is followed by an uppercase initial, kept case-sensitive so lowercase manner values such as `By appointment` remain valid.                                                                    |
| `LAYOUT_DATELINE_PATTERN`   | const | `RegExp`                                      | Matches a publication or update dateline verb followed by an optional `on` and a temporal token (month, weekday, relative day, ISO/slash date, four-digit year `1900`–`2099`, day-then-month, or `N <unit> ago`), matching `may` only before a day or year. |
| `LAYOUT_COLON_PATTERN`      | const | `RegExp`                                      | Matches a Pandoc fenced-div delimiter line consisting of three or more colons alone.                                                                                                                                                                        |
| `LAYOUT_SENTENCE_PATTERN`   | const | `RegExp`                                      | Matches a sentence end that more text follows.                                                                                                                                                                                                              |
| `HTML_BLOCK_NAMES`          | const | `readonly string[]`                           | Lists the element names that open an HTML block of condition `block`.                                                                                                                                                                                       |
| `HTML_CARRIED_NAMES`        | const | `readonly string[]`                           | Lists the element names that `htmlToMarkdown` keeps as raw HTML, because Markdown has no syntax for them.                                                                                                                                                   |
| `HTML_TABLE_NAMES`          | const | `readonly string[]`                           | Lists the element names that hold the rows and columns of a raw table, and no content of their own.                                                                                                                                                         |
| `HTML_TABLE_HOLDERS`        | const | `Readonly<Record<string, readonly string[]>>` | Lists the elements that can hold each part of a table directly.                                                                                                                                                                                             |
| `HTML_HEADING_NAMES`        | const | `readonly string[]`                           | Lists the element names of the headings.                                                                                                                                                                                                                    |
| `HTML_BLOCKLESS_PATTERN`    | const | `RegExp`                                      | Matches the name of an element that holds no Markdown block — a `p`, a heading, or a `ruby`.                                                                                                                                                                |
| `HTML_VOID_PATTERN`         | const | `RegExp`                                      | Matches raw HTML that opens with a void element that `htmlToMarkdown` writes as a raw tag.                                                                                                                                                                  |
| `MARKDOWN_ELEMENTS`         | const | `readonly string[]`                           | Lists the element names that `renderMarkdownHTML` lets `sanitize` keep.                                                                                                                                                                                     |
| `MARKDOWN_ATTRIBUTES`       | const | `readonly string[]`                           | Lists the attribute names that `renderMarkdownHTML` lets `sanitize` keep.                                                                                                                                                                                   |
| `HTML_LITERAL_NAMES`        | const | `readonly string[]`                           | Lists the element names that open an HTML block of condition `literal`.                                                                                                                                                                                     |
| `LINK_PARENTHESES_LIMIT`    | const | `32`                                          | Caps how deep unescaped parentheses nest in a bare link address.                                                                                                                                                                                            |
| `LINK_LABEL_LIMIT`          | const | `999`                                         | Caps the characters between the brackets of a link label.                                                                                                                                                                                                   |
| `TABLE_PAD_LIMIT`           | const | `524288`                                      | Caps the empty cells a table adds to its short rows before a further row is refused.                                                                                                                                                                        |
| `LAYOUT_DEFINITION_PATTERN` | const | `RegExp`                                      | Matches a link reference definition that stands on one layout line and captures its label and address.                                                                                                                                                      |
| `LAYOUT_CLAUSE_PATTERN`     | const | `RegExp`                                      | Matches a sentence end or semicolon that more text follows.                                                                                                                                                                                                 |
| `LAYOUT_RATIO_PATTERN`      | const | `RegExp`                                      | Matches text that holds both a digit and a whitespace-delimited slash.                                                                                                                                                                                      |
| `LAYOUT_CELL_PATTERN`       | const | `RegExp`                                      | Matches the opening character a delimited header cell can carry.                                                                                                                                                                                            |
| `LAYOUT_LETTER_PATTERN`     | const | `RegExp`                                      | Matches text that opens with a Unicode letter.                                                                                                                                                                                                              |
| `OUTLINE_BULLET_PATTERN`    | const | `RegExp`                                      | Matches a bullet outline marker and captures its symbol and content.                                                                                                                                                                                        |
| `OUTLINE_WRAPPED_PATTERN`   | const | `RegExp`                                      | Matches a parenthesized or bracketed outline marker and captures its token and content.                                                                                                                                                                     |
| `OUTLINE_SUFFIXED_PATTERN`  | const | `RegExp`                                      | Matches an outline marker closed by a period or parenthesis and captures its parts.                                                                                                                                                                         |
| `DIVISION_HEADER_PATTERN`   | const | `RegExp`                                      | Matches a numbered part, chapter, section, or appendix line and captures its marker and title.                                                                                                                                                              |
| `DOTTED_HEADER_PATTERN`     | const | `RegExp`                                      | Matches a dotted-number header line and captures its marker and title.                                                                                                                                                                                      |

Card guard tradeoffs: `LAYOUT_BYLINE_PATTERN` requires an uppercase initial (keeping `By appointment` valid while also matching Title-Case `By Appointment` and `By Region` above `42`); `LAYOUT_DATELINE_PATTERN` narrows `on` to an optional prefix before temporal arms (keeping `Released on schedule` and `Updated on save` valid while also matching `Updated 2024 records`).

### Parsers

The block/inline parsing pipeline, from [`parsers.ts`](../src/core/parsers.ts) — the orchestration `parseMarkdown` composes out of `helpers.ts`'s pure scanning leaves. `parseBlocks` is the recursive spine; each parser is exported and independently testable. The construct scanners it composes (`collectTable` / `collectList`) are leaves and live in [`helpers.ts`](../src/core/helpers.ts) with the other scanners; each calls back into the preceding phase entry, so the two files are mutually recursive by design.

| Name                      | Kind     | Signature                                                                                                                                                                                                                                                | Summary                                                                                                                                                                                                                                                      |
| ------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `parseBlocks`             | function | `(lines: readonly MarkdownSource[], depth: number, spans?: Map<MarkdownNode, MarkdownSpan>, end?: number, definitions?: Map<string, LinkResource>, tasks?: Map<InlineNode[], MarkdownSource>, gaps?: Set<readonly BlockNode[]>) => readonly BlockNode[]` | Parses a run of markdown lines into a block AST, recursing into nested blockquotes, list items, and depth-capped degrade paragraphs.                                                                                                                         |
| `parseMarkdown`           | function | `(markdown: string) => MarkdownDocument`                                                                                                                                                                                                                 | Parses a markdown string into a typed `MarkdownDocument` AST through the block phase — the document half of what `parseMarkdownProvenance` returns. Malformed markdown degrades to literal text, so the parse never throws.                                  |
| `parseMarkdownProvenance` | function | `(markdown: string) => MarkdownParseResult`                                                                                                                                                                                                              | Parses a markdown string into a document and its original-source spans. Malformed markdown degrades to literal text, so the parse never throws.                                                                                                              |
| `parseInline`             | function | `(text: string) => readonly InlineNode[]`                                                                                                                                                                                                                | Parses inline markdown text (emphasis, struck text, code spans, links, images, and hard breaks) into inline AST nodes, coalescing adjacent text runs and reading no block structure. Malformed markdown degrades to literal text, so the parse never throws. |
| `parseFence`              | function | `(text: string) => FenceBlock \| undefined`                                                                                                                                                                                                              | Parses a whole string as a single closed fenced code block, rejecting surrounding non-blank lines, unclosed fences, and 4-space or tab-indented fence lines.                                                                                                 |
| `parseLayoutBlocks`       | function | `(lines: readonly MarkdownSource[], depth: number, tab?: number, spans?: Map<LayoutTreeNode, MarkdownSpan>) => readonly LayoutNode[]`                                                                                                                    | Parses a slice of layout line sources into structured `LayoutNode` blocks with section hierarchy, nested outlines, tables, cards, key-value pairs, stacked declarations, verbatim code, quotes, thematic breaks, and unwrapped flowing paragraphs.           |
| `parseLayout`             | function | `(text: string, options?: LayoutOptions) => LayoutDocument`                                                                                                                                                                                              | Parses a plain-text or PDF-extracted document into a structured `LayoutDocument` AST without building provenance maps.                                                                                                                                       |
| `parseLayoutProvenance`   | function | `(text: string, options?: LayoutOptions) => LayoutParseResult`                                                                                                                                                                                           | Parses a plain-text or PDF-extracted document into a `LayoutDocument` paired with a UTF-16 `MarkdownSpan` provenance map covering the document and every structural node inside it.                                                                          |
| `parseCSVLayout`          | function | `(input: string, options?: CSVLayoutOptions) => CSVLayoutResult \| undefined`                                                                                                                                                                            | Parses a delimited input string (CSV, TSV, or semicolon) into a `LayoutTable` with exact UTF-16 `MarkdownSource` provenance, quarantining ragged rows rather than padding.                                                                                   |

### Helpers

Pure, total leaves from [`helpers.ts`](../src/core/helpers.ts) — the line and character structural predicates the block and inline phases test raw lines with, the scanning functional core `parsers.ts` composes, the AST-crossing projections (`markdownToHTML`, `renderMarkdown`, `htmlToMarkdown`) plus the projection leaves they are built from, and the traversal engines `Markdown` delegates to. Every function is unit-testable in isolation; malformed input degrades to text, never throws. A predicate over a raw `string` narrows no type, so it is a leaf here rather than a guard in `validators.ts`; `renderMarkdownHTML` drives the `HTML` class, so it sits in [`compilers.ts`](../src/core/compilers.ts) instead (§ [Compilers](#compilers)). `projectHTMLLeaf`'s leaf parameter is html's own `TextNode`, written `HTMLTextNode` in the signature to keep it apart from this package's `TextRun`.

| Name                              | Kind     | Signature                                                                                                                                                                                                                                                            | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `splitLines`                      | function | `(markdown: string) => readonly MarkdownSource[]`                                                                                                                                                                                                                    | Splits a markdown document into offset-bearing lines while normalizing CRLF and bare CR terminators at the line boundary. A single trailing terminator does not yield a final empty line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `sliceSource`                     | function | `(source: MarkdownSource, from: number, to: number) => MarkdownSource`                                                                                                                                                                                               | Slices derived markdown text and narrows each intersecting source segment to the same text-relative range.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `joinSources`                     | function | `(sources: readonly MarkdownSource[], separator: string) => MarkdownSource`                                                                                                                                                                                          | Joins offset-bearing markdown sources while mapping a separator to the original region between adjacent mapped sources.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `projectMarkdownSpan`             | function | `(source: MarkdownSource, from: number, to: number) => MarkdownSpan \| undefined`                                                                                                                                                                                    | Projects a derived text range through its segments to a half-open region of the original markdown string.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `trimSource`                      | function | `(source: MarkdownSource) => MarkdownSource`                                                                                                                                                                                                                         | Trims an offset-bearing source without losing the coordinates of its retained text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `normalizeParagraphLine`          | function | `(source: MarkdownSource, breaks: boolean) => MarkdownSource`                                                                                                                                                                                                        | Strips the spaces and tabs before one paragraph line, and those after a last line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `countIndent`                     | function | `(line: string) => number`                                                                                                                                                                                                                                           | Counts the leading space / tab characters on `line` (a tab counts as one) — the indent that decides whether a list item's continuation belongs to the item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `isFlankingWhitespace`            | function | `(character: string) => boolean`                                                                                                                                                                                                                                     | Checks whether `character` is whitespace under the emphasis flanking rule — a space, a tab, or a newline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `isEscapable`                     | function | `(character: string) => boolean`                                                                                                                                                                                                                                     | Checks whether `character` is escapable by a leading backslash — any of the 32 CommonMark ASCII punctuation characters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `isBlankLine`                     | function | `(line: string) => boolean`                                                                                                                                                                                                                                          | Checks whether `line` is blank — empty, or containing only whitespace — the markdown definition of a blank line that block parsing uses to separate paragraphs, skip gaps, and end list continuations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `isQuote`                         | function | `(line: string) => boolean`                                                                                                                                                                                                                                          | Checks whether `line` is a blockquote line (`>` optionally indented up to three spaces) — its content is de-quoted by `stripQuote`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `isFenceClose`                    | function | `(line: string, marker: string) => boolean`                                                                                                                                                                                                                          | Checks whether `line` closes a fence opened by `marker` — the same fence character, a run at least as long, up to three leading spaces, and nothing else but trailing whitespace.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `isFenceWhitespace`               | function | `(character: string \| undefined) => boolean`                                                                                                                                                                                                                        | Checks whether `character` is a regex-`\s`-equivalent whitespace character — the character class `isFenceClose`'s scan treats as surrounding padding.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `isThematicBreak`                 | function | `(line: string) => boolean`                                                                                                                                                                                                                                          | Checks whether `line` is a thematic break (horizontal rule) — up to three leading spaces, three or more of the same marker `-`, `*`, or `_` (optionally space-separated), and nothing else (`---`, `***`, `___`, `- - -`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `isTableStart`                    | function | `(header: string, delimiter: string \| undefined) => boolean`                                                                                                                                                                                                        | Checks whether the pair (`header`, `delimiter`) opens a GFM table — `delimiter` is a row of `\|`-separated cells matching `:?-+:?` with the same cell count as `header`, the GFM §4.10 rule that a table requires a header row immediately followed by a matching delimiter row.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `extractHeading`                  | function | `(line: string) => HeadingMatch \| undefined`                                                                                                                                                                                                                        | Extracts an ATX heading line (`#` … `######` with up to three leading spaces) into its level, trimmed text, and text offset.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `extractFence`                    | function | `(line: string) => FenceMatch \| undefined`                                                                                                                                                                                                                          | Extracts a fenced-code opening line (\`\`\`\` \`\`\` \`\`\`\` or \`~~~\` with up to three leading spaces, optionally with an info string) into its `{ marker, lang, meta }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `extractListItem`                 | function | `(line: string) => ListItemMatch \| undefined`                                                                                                                                                                                                                       | Extracts a list-item line (`-` / `*` / `+` bullet, or `1.` / `1)` ordinal) into its `ListItemMatch`, including empty items, tab-expanded indent columns, and the CommonMark 5-space indented-code marker width cap.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `stripQuote`                      | function | `(source: MarkdownSource) => MarkdownSource`                                                                                                                                                                                                                         | Strips one level of blockquote marker (`>` plus one optional following space or tab) from an offset-bearing blockquote line, so the de-quoted source re-parses as nested blocks without losing its original coordinates.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `splitTableRow`                   | function | `(row: string) => readonly string[]`                                                                                                                                                                                                                                 | Splits one GFM table row into its cell strings — outer pipes are optional, a pipe escaped by an odd backslash run is literal, pipes inside inline backtick code spans do not split cells, and a single leading/trailing outer pipe is stripped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `splitBarePipeSources`            | function | `(row: MarkdownSource) => readonly MarkdownSource[]`                                                                                                                                                                                                                 | Splits an offset-bearing bare pipe row on every unescaped `\|` outside backtick code spans without stripping leading or trailing outer pipes, honoring backslash parity and preserving exact UTF-16 `MarkdownSegment` provenance across `k + 1` cells for `k` unescaped pipes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `splitTableSources`               | function | `(row: MarkdownSource) => readonly MarkdownSource[]`                                                                                                                                                                                                                 | Splits an offset-bearing GFM table row into offset-bearing cells, honoring backslash parity, backtick code spans, and strict outer pipe stripping.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `delimiterToAlignments`           | function | `(delimiter: string) => ReadonlyArray<TableAlign \| null>`                                                                                                                                                                                                           | Derives the per-column `TableAlign` list from a GFM delimiter row — `:---` left, `---:` right, `:---:` center, and `---` as the explicit no-alignment marker represented by `null`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `extractHTMLCondition`            | function | `(line: string) => HTMLBlockCondition \| undefined`                                                                                                                                                                                                                  | Extracts the start condition of the HTML block a line opens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `matchesHTMLClose`                | function | `(line: string, condition: HTMLBlockCondition) => boolean`                                                                                                                                                                                                           | Checks whether a line meets the end condition of an HTML block.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `startsBlock`                     | function | `(lines: readonly string[], index: number) => boolean`                                                                                                                                                                                                               | Checks whether the line at `index` starts a new block kind that interrupts a paragraph (heading / fence / thematic break / blockquote / HTML block of any condition but `complete` / non-empty unordered or `1.` list / table).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `unescapeText`                    | function | `(text: string) => string`                                                                                                                                                                                                                                           | Resolves backslash escapes and character references in a raw string to their literal characters in one pass — used for a link `href` and a fence's info string, which are not otherwise inline-parsed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `coalesceText`                    | function | `(nodes: readonly InlineNode[], spans?: Map<MarkdownNode, MarkdownSpan>) => readonly InlineNode[]`                                                                                                                                                                   | Merges adjacent text nodes into one — the inline scanner emits a text node per unrecognized character, so coalescing keeps the AST clean and assertion-friendly.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `scanCode`                        | function | `(source: string, start: number, to: number) => CodeSpanMatch \| undefined`                                                                                                                                                                                          | Scans an inline code span at `start` (a \`\` \` \`\`-run … a matching \`\` \` \`\`-run of the same length, folding line breaks to spaces per CommonMark). Returns the span's literal text + end index, or `undefined` when no matching closer exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `scanLink`                        | function | `(source: string, start: number, to: number, depth?: number) => LinkScan \| undefined`                                                                                                                                                                               | Scans a link `[text](href)` at `start` and returns the parsed node and end index.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `scanEmphasis`                    | function | `(source: string, start: number, to: number, depth?: number) => EmphasisScan \| undefined`                                                                                                                                                                           | Scans an emphasis run at `start` (`*` / `_`, doubled for strong) through `locateEmphasis`, and returns the parsed node and end index.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `locateLink`                      | function | `(source: string, start: number, to: number) => LinkBounds \| undefined`                                                                                                                                                                                             | Locates an inline link `[text](href "title")` at `start`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `locateEmphasis`                  | function | `(source: string, start: number, to: number) => EmphasisBounds \| undefined`                                                                                                                                                                                         | Locates an emphasis run at `start` (`*` / `_`, single or doubled for strong) under CommonMark flanking and nesting rules in linear worst-case time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `scanInline`                      | function | `(source: string, from: number, to: number, depth?: number) => readonly InlineNode[]`                                                                                                                                                                                | Scans the window `[from, to)` of `source` into inline nodes — linear worst-case runtime across emphasis, struck text, links, images, hard breaks, and code spans.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `scanInlineSource`                | function | `(source: MarkdownSource, from: number, to: number, spans?: Map<MarkdownNode, MarkdownSpan>, depth?: number, emphasisBounds?: ReadonlyMap<number, EmphasisBounds>, definitions?: ReadonlyMap<string, LinkResource>, bounds?: InlineBounds) => readonly InlineNode[]` | Scans an offset-bearing inline window and optionally records each emitted node against the original markdown string.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `scanLinkDestination`             | function | `(source: string, start: number, to: number) => LinkPartMatch \| undefined`                                                                                                                                                                                          | Scans a link destination at `start`, in its `<…>` form or its bare form.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `scanLinkTitle`                   | function | `(source: string, start: number, to: number) => LinkPartMatch \| undefined`                                                                                                                                                                                          | Scans a link title at `start`, in double quotes, single quotes, or parentheses.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `scanLinkResource`                | function | `(source: string, start: number, to: number) => LinkResourceMatch \| undefined`                                                                                                                                                                                      | Scans the parenthesized address and title of an inline link at `start`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `scanLinkLabel`                   | function | `(source: string, start: number, to: number) => LinkPartMatch \| undefined`                                                                                                                                                                                          | Scans a link label `[…]` at `start`, which holds no unescaped bracket.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `scanLinkDefinition`              | function | `(source: string, start: number) => LinkDefinition \| undefined`                                                                                                                                                                                                     | Scans a link reference definition `[label]: destination "title"` that starts at `start`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `locateAddress`                   | function | `(source: string, start: number, to: number) => LinkBounds \| undefined`                                                                                                                                                                                             | Locates a bare address that opens with `http://`, `https://`, or `www.` at `start`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `locateMailbox`                   | function | `(source: string, at: number, from: number, to: number) => LinkBounds \| undefined`                                                                                                                                                                                  | Locates a bare electronic mail address by the `@` at `at`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `matchesAddressStart`             | function | `(source: string, start: number) => boolean`                                                                                                                                                                                                                         | Checks whether `http://`, `https://`, or `www.` stands at `start`, at the start of the text or after white space, `*`, `_`, `~`, or `(`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `findAddressEnd`                  | function | `(source: string, start: number, to: number) => number`                                                                                                                                                                                                              | Finds the end of a bare address before its trailing punctuation leaves it — the first white space or `<` of `[start, to)`, or `to`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `findDomainEnd`                   | function | `(source: string, start: number) => number`                                                                                                                                                                                                                          | Finds the end of the run of domain characters and periods at `start`. After a domain is refused no later address of that run has a valid one, because its last two segments are the same.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `collectHeldAddresses`            | function | `(source: string, candidates: readonly AddressCandidate[], bounds: Pick<InlineBounds, 'codes' \| 'links' \| 'tags'>, to: number) => ReadonlyMap<number, LinkBounds>`                                                                                                 | Collects the bare addresses among the candidates that the inline phase met inside open brackets, after every bracket is resolved.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `locateAutolink`                  | function | `(source: string, start: number, to: number) => LinkBounds \| undefined`                                                                                                                                                                                             | Locates an autolink `<uri>` or `<email>` at `start`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `locateHTMLTag`                   | function | `(source: string, start: number, to: number, missing?: Set<string>) => number \| undefined`                                                                                                                                                                          | Locates the end of a raw HTML tag, comment, processing instruction, declaration, or CDATA section at `start`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `collectBacktickRuns`             | function | `(source: string, from: number, to: number) => ReadonlyMap<number, number>`                                                                                                                                                                                          | Collects the start of the last whole backtick run of each length in `[from, to)`, so a run has a closer only when the start for its length lies past it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `collectInlineBounds`             | function | `(source: string, from: number, to: number, definitions?: ReadonlyMap<string, LinkResource>) => InlineBounds`                                                                                                                                                        | Collects every code span, link, image, autolink, bare address, and raw HTML tag of `[from, to)` in one pass over a stack of open brackets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `deferInline`                     | function | `(source: MarkdownSource, tasks: Map<InlineNode[], MarkdownSource>) => readonly InlineNode[]`                                                                                                                                                                        | Records an inline source to scan after every definition is known and hands back its empty content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `drainInlines`                    | function | `(tasks: ReadonlyMap<InlineNode[], MarkdownSource>, definitions: ReadonlyMap<string, LinkResource>, spans?: Map<MarkdownNode, MarkdownSpan>) => void`                                                                                                                | Scans every deferred inline source and fills its content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `collectLayoutDefinitions`        | function | `(lines: readonly MarkdownSource[]) => ReadonlySet<number>`                                                                                                                                                                                                          | Collects the lines of a layout document that hold a link reference definition at a block boundary.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `collectTable`                    | function | `(lines: readonly MarkdownSource[], start: number, spans?: Map<MarkdownNode, MarkdownSpan>, definitions?: ReadonlyMap<string, LinkResource>, tasks?: Map<InlineNode[], MarkdownSource>) => TableCollection`                                                          | Collects a GFM table starting at a header row, parsing the header, the alignment row, and each contiguous body row that follows, up to the row `TABLE_PAD_LIMIT` refuses.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `collectList`                     | function | `(lines: readonly MarkdownSource[], start: number, depth: number, spans?: Map<MarkdownNode, MarkdownSpan>, end?: number, definitions?: Map<string, LinkResource>, tasks?: Map<InlineNode[], MarkdownSource>) => ListCollection`                                      | Collects a list starting at the first item, gathering sibling items sharing the same indent, ordering, and delimiter, handling loose blank lines and nested items up to `MARKDOWN_MAX_DEPTH`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `markdownToHTML`                  | function | `(node: MarkdownNode) => HTMLDocument`                                                                                                                                                                                                                               | Projects a `MarkdownNode` into an unsanitized `HTMLDocument`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `renderMarkdown`                  | function | `(node: MarkdownNode) => string`                                                                                                                                                                                                                                     | Renders a `MarkdownNode` to its canonical markdown source — the inverse projection of `renderMarkdownHTML`. It is the serializer a `parse(renderMarkdown(doc))` round-trip is built on. Canonical forms: `*` / `**` emphasis at even emphasis nesting depths and `_` / `__` at odd depths, `~~` around struck text and `~` around struck text inside it, `-` or `*` bullets, `N.` sequential ordinals (from the list's `start`), `---` or `___` thematic breaks, fenced code blocks (backtick run widened past any 3+ backtick run inside the body), ATX headings (an underline under a level 1 or 2 heading of several lines), `>`-prefixed blockquote lines, GFM tables (1-space-padded cells, a backslash before each literal pipe, an alignment delimiter row), `[text](href)` links, `![alt](src)` images, and two-space hard breaks. A `text` node's literal content is backslash-escaped wherever it would otherwise re-parse as markup, so parsing the rendered source returns the node it was rendered from. |
| `htmlToMarkdown`                  | function | `(node: HTMLNode) => MarkdownDocument`                                                                                                                                                                                                                               | Projects an `@orkestrel/html` `HTMLNode` into a `MarkdownDocument` — the HTML→markdown direction, and the inverse of `markdownToHTML`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `createProjection`                | function | `(parts?: Partial<MarkdownProjection>) => MarkdownProjection`                                                                                                                                                                                                        | Builds an HTML-to-markdown projection with absent fields defaulted from `EMPTY_PROJECTION` and the block/inline exclusivity invariant enforced.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `trimInlines`                     | function | `(nodes: readonly InlineNode[]) => readonly InlineNode[]`                                                                                                                                                                                                            | Trims the whitespace at the two ends of an inline run — the leading whitespace of a leading text node and the trailing whitespace of a trailing one — dropping either node when nothing survives.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `normalizeInlines`                | function | `(nodes: readonly InlineNode[], breaks: boolean) => readonly InlineNode[]`                                                                                                                                                                                           | Reduces an inline run to the shape markdown can actually write back: adjacent text coalesced, empty text dropped, ASCII white space collapsed as HTML reads it, and every hard break either kept as a real line ending or written as a raw `<br>`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `mergeProjections`                | function | `(children: readonly MarkdownProjection[]) => MarkdownProjection`                                                                                                                                                                                                    | Combines the projections of one node's children into the projection of that node — the single place inline runs become paragraphs, so no ancestor has to decide it twice.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `projectHTMLLeaf`                 | function | `(leaf: CommentNode \| DoctypeNode \| HTMLTextNode) => MarkdownProjection`                                                                                                                                                                                           | Projects one HTML leaf — a text node, a comment, or a doctype — to its `MarkdownProjection`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `projectHTMLNode`                 | function | `(node: ElementNode \| HTMLDocument, children: readonly MarkdownProjection[]) => MarkdownProjection`                                                                                                                                                                 | Projects one HTML container — the document root or an element — from its children's already-computed projections. The element mapping, and the only place that decides what an HTML tag becomes in markdown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `projectHTMLElement`              | function | `(node: ElementNode, children: readonly MarkdownProjection[]) => MarkdownProjection`                                                                                                                                                                                 | Projects one HTML element from its children's projections, by the element mapping that `projectHTMLNode` documents.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `collectTableSlots`               | function | `(element: ElementNode, children: readonly MarkdownProjection[]) => ReadonlyArray<readonly [element: ElementNode, cell: MarkdownCell]>`                                                                                                                              | Pairs each table cell under an element with the cell that its handler gave.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `projectionToBlocks`              | function | `(projection: MarkdownProjection) => readonly BlockNode[]`                                                                                                                                                                                                           | Reads a projection as block content — the view a document, a blockquote, and a list item each need.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `projectionToInlines`             | function | `(projection: MarkdownProjection) => readonly InlineNode[]`                                                                                                                                                                                                          | Reads a projection as inline content — the view a link, an emphasis, and a table cell each need.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `walkMarkdownNodes`               | function | `(node: MarkdownNode) => Generator<MarkdownNode>`                                                                                                                                                                                                                    | Walks a `MarkdownNode` depth-first, pre-order, root-inclusive — yields the node itself, then recurses into its children (block children, list items, image/link inline children, table header/row cells' inline nodes) in walk order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `foldMarkdownTree`                | function | `<T>(node: MarkdownNode, handlers: MarkdownHandlerMap<T>) => T`                                                                                                                                                                                                      | Folds a `MarkdownNode` into a `T` through a total catamorphism — children are folded first (post-order), then the node's own `MarkdownHandler` is invoked with the already-folded children.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `rewriteMarkdownDocument`         | function | `(document: MarkdownDocument, rewrite: MarkdownRewriteHandler) => MarkdownDerivation<MarkdownDocument>`                                                                                                                                                              | Rewrites a `MarkdownDocument` bottom-up (copy-on-write) — each node's children are rewritten first (post-order), then `rewrite` is applied to the node itself; the document root is never passed to `rewrite` (the `element: 'document'` invariant always holds). A table's inline cells and a list's items are rewritten too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `flattenText`                     | function | `(node: MarkdownNode) => string`                                                                                                                                                                                                                                     | Concatenates the `value` / `code` content of every descendant text / code-span / code-block / raw HTML node under `node`, including image alternative content, in walk order — the plain-text projection of an AST (search indexing, word counts, a text-only preview).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `extractGridCellText`             | function | `(slot: HTMLTableGridCell \| undefined, cellCache: ReadonlyMap<ElementNode, MarkdownCell>) => string`                                                                                                                                                                | Extracts collapsed plain text for one HTML table grid slot from a precomputed cell cache.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `isGridRowBlank`                  | function | `(row: ReadonlyArray<HTMLTableGridCell \| undefined> \| undefined, cellCache: ReadonlyMap<ElementNode, MarkdownCell>) => boolean`                                                                                                                                    | Reports whether every slot in an HTML table grid row projects to blank text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `isLeadingParentheticalBannerRow` | function | `(row: ReadonlyArray<HTMLTableGridCell \| undefined> \| undefined, cellCache: ReadonlyMap<ElementNode, MarkdownCell>, columnCount: number) => boolean`                                                                                                               | Reports whether an HTML table's leading row is a single parenthetical metadata banner across at least three grid columns.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `computeTableHeaderIndices`       | function | `(rows: ReadonlyArray<ReadonlyArray<HTMLTableGridCell \| undefined>>, hasExplicitRows: boolean) => ReadonlySet<number>`                                                                                                                                              | Computes the zero-based header row indices for a normalized HTML table grid.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `isStandaloneSuffixCell`          | function | `(leftText: string, rightText: string) => boolean`                                                                                                                                                                                                                   | Reports whether an adjacent right table cell is a standalone unit or unclosed-paren suffix for the numeric left cell.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

The iterative engines compose these node and scan operations. Child results are supplied in traversal order; span recorders and cell-pair logs belong to the operation that calls them.

| Name                           | Kind     | Signature                                                                                                                                                                                                                                                                | Summary                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projectMarkdownNode`          | function | `(current: MarkdownNode, children: ReadonlyArray<HTMLNode \| undefined>, depth?: number, linked?: boolean) => HTMLNode \| undefined`                                                                                                                                     | Projects one markdown node from its already projected children.                                                                                                                                                                                                                                                                          |
| `renderMarkdownNode`           | function | `(current: MarkdownNode, children: readonly string[], literal: string, emphasis: number, alternateList?: boolean, strike?: number, loose?: boolean) => string`                                                                                                           | Renders one markdown node from its rendered children and escaped literal text.                                                                                                                                                                                                                                                           |
| `foldMarkdownNode`             | function | `<T>(node: MarkdownNode, handlers: MarkdownHandlerMap<T>, children: readonly T[]) => T`                                                                                                                                                                                  | Dispatches one markdown node and its folded children to the matching handler.                                                                                                                                                                                                                                                            |
| `rebuildMarkdownNode`          | function | `(current: MarkdownNode, children: readonly MarkdownNode[]) => MarkdownNode`                                                                                                                                                                                             | Rebuilds one markdown node when accepted child replacements change its identity.                                                                                                                                                                                                                                                         |
| `rebuildMarkdownCell`          | function | `(cell: readonly InlineNode[], outputs: Iterator<MarkdownNode, undefined>, pairs: Array<readonly [InlineNode, InlineNode]>) => readonly InlineNode[]`                                                                                                                    | Rebuilds a table cell and records each input and accepted output pair.                                                                                                                                                                                                                                                                   |
| `acceptMarkdownNode`           | function | `(current: MarkdownNode, rebuilt: MarkdownNode, result: MarkdownNode) => MarkdownNode`                                                                                                                                                                                   | Accepts a rewritten node only when it fits the original node slot.                                                                                                                                                                                                                                                                       |
| `walkMarkdownCharacters`       | function | `(source: string, from: number, to: number) => Generator<readonly [number, string], void, unknown>`                                                                                                                                                                      | Yields UTF-16 offsets and characters within a markdown scan window.                                                                                                                                                                                                                                                                      |
| `countMarkdownRun`             | function | `(source: string, start: number, to: number) => number`                                                                                                                                                                                                                  | Counts consecutive copies of the character at the start of a scan window.                                                                                                                                                                                                                                                                |
| `findFollowingNode`            | function | `(nodes: readonly MarkdownNode[], start: number) => MarkdownNode \| undefined`                                                                                                                                                                                           | Finds the next defined markdown node at or after an array offset.                                                                                                                                                                                                                                                                        |
| `escapeFenceText`              | function | `(text: string) => string`                                                                                                                                                                                                                                               | Escapes one part of a fence's info string so it parses back to the same text.                                                                                                                                                                                                                                                            |
| `extractTaskMarker`            | function | `(text: string) => TaskMarkerMatch \| undefined`                                                                                                                                                                                                                         | Extracts the marker of a task item — `[ ]`, `[x]`, or `[X]`, then white space — from the start of a paragraph's text.                                                                                                                                                                                                                    |
| `matchesTaskItem`              | function | `(item: ListItemNode) => boolean`                                                                                                                                                                                                                                        | Determines whether an item is written as a task item — it holds `checked`, and its first block is a paragraph with content.                                                                                                                                                                                                              |
| `matchesMarkerEdge`            | function | `(node: MarkdownNode \| undefined, last: boolean) => boolean`                                                                                                                                                                                                            | Checks whether the written marker at one end of struck text or of an emphasis faces punctuation that a parsed document can put there, so a letter on its other side keeps it from pairing.                                                                                                                                               |
| `matchesRemovedTag`            | function | `(tag: HTMLTag) => boolean`                                                                                                                                                                                                                                              | Determines whether a raw tag names an element that `sanitize` removes with its content, so the page shows the tag as text.                                                                                                                                                                                                               |
| `scanMarkup`                   | function | `(value: string) => ReadonlyArray<HTMLTag \| string> \| undefined`                                                                                                                                                                                                       | Scans raw HTML into its tags and the text between them, in source order.                                                                                                                                                                                                                                                                 |
| `locateImpliedCloses`          | function | `(name: string, places: ReadonlyMap<string, readonly number[]>) => ReadonlyArray<readonly [place: number, barrier: number \| undefined]>`                                                                                                                                | Locates the open elements that a start tag closes without an end tag, and each one that an element inside it keeps open, by the `IMPLIED_CLOSERS` and `IMPLIED_BARRIERS` of `@orkestrel/html`.                                                                                                                                           |
| `locateBrowserCloses`          | function | `(name: string, places: ReadonlyMap<string, readonly number[]>) => readonly number[]`                                                                                                                                                                                    | Locates the open elements that a browser closes at a start tag and that `locateImpliedCloses` leaves open.                                                                                                                                                                                                                               |
| `collectMarkup`                | function | `(nodes: readonly MarkdownNode[], depth?: number, linked?: boolean) => readonly [ pieces: ReadonlyMap<number, ReadonlyArray<HTMLTag \| string>>, levels: readonly number[] ]`                                                                                            | Collects the raw HTML nodes of one parent that reach the page as elements, and how many of those elements stand open before each node.                                                                                                                                                                                                   |
| `projectMarkdownChildren`      | function | `(nodes: readonly MarkdownNode[], children: ReadonlyArray<HTMLNode \| undefined>, depth?: number, linked?: boolean) => readonly HTMLNode[]`                                                                                                                              | Projects the children of one parent, with each run of raw HTML among them as real elements.                                                                                                                                                                                                                                              |
| `collapseSpaceWithinLines`     | function | `(text: string) => string`                                                                                                                                                                                                                                               | Collapses each run of ASCII white space as HTML reads it, and keeps one line feed for a run that holds one.                                                                                                                                                                                                                              |
| `joinInlineLines`              | function | `(nodes: readonly InlineNode[]) => readonly InlineNode[]`                                                                                                                                                                                                                | Rewrites inline content for a place that holds one line: each soft break becomes a space, and each hard break becomes a raw `<br>`, at every depth.                                                                                                                                                                                      |
| `normalizeBlockInlines`        | function | `(nodes: readonly InlineNode[], breaks: boolean) => readonly InlineNode[]`                                                                                                                                                                                               | Normalizes the inline run of a paragraph or a heading, so its first line never reads as a raw HTML block.                                                                                                                                                                                                                                |
| `restoreLeadingBreak`          | function | `(nodes: readonly InlineNode[]) => readonly InlineNode[]`                                                                                                                                                                                                                | Restores the hard break that `normalizeBlockInlines` wrote as a raw `<br>`, for a run that opens no block.                                                                                                                                                                                                                               |
| `mergeCodeAndStrike`           | function | `(nodes: readonly InlineNode[]) => readonly InlineNode[]`                                                                                                                                                                                                                | Joins adjacent code spans, and adjacent struck runs, into one.                                                                                                                                                                                                                                                                           |
| `mergeVoidTagBlocks`           | function | `(blocks: readonly BlockNode[]) => readonly BlockNode[]`                                                                                                                                                                                                                 | Joins adjacent raw blocks that each hold one void tag into one paragraph, because a page shows them on one line.                                                                                                                                                                                                                         |
| `inlinesToBlock`               | function | `(nodes: readonly InlineNode[]) => BlockNode \| undefined`                                                                                                                                                                                                               | Reads a bare inline run as the block that holds it: a paragraph, or a raw HTML block for one tag alone.                                                                                                                                                                                                                                  |
| `flattenVisibleText`           | function | `(node: MarkdownNode) => string`                                                                                                                                                                                                                                         | Concatenates the words of a node without its raw HTML — the plain text a table heuristic and a flattened cell read.                                                                                                                                                                                                                      |
| `renderStartTag`               | function | `(element: ElementNode) => string`                                                                                                                                                                                                                                       | Renders the start tag of an element, with the attributes a rendered page can carry.                                                                                                                                                                                                                                                      |
| `renderTightHTML`              | function | `(blocks: readonly BlockNode[]) => string`                                                                                                                                                                                                                               | Renders blocks as HTML text that fits in one raw block, with each paragraph outside a raw element as its inline content alone.                                                                                                                                                                                                           |
| `tightenItems`                 | function | `(items: readonly ListItemNode[]) => readonly ListItemNode[]`                                                                                                                                                                                                            | Rewrites the items of a tight list so that its raw blocks need no blank line: in each item, the first raw block and every block after it become one raw block.                                                                                                                                                                           |
| `projectHTMLBlock`             | function | `(element: ElementNode, blocks: readonly BlockNode[], tight: boolean) => readonly BlockNode[]`                                                                                                                                                                           | Projects an element that Markdown has no syntax for as raw HTML around its content.                                                                                                                                                                                                                                                      |
| `extractCheckbox`              | function | `(blocks: readonly BlockNode[]) => readonly [checked: boolean, blocks: readonly BlockNode[]] \| undefined`                                                                                                                                                               | Extracts the checkbox that opens an item, and the blocks without it.                                                                                                                                                                                                                                                                     |
| `matchesPlainTable`            | function | `(table: ElementNode) => boolean`                                                                                                                                                                                                                                        | Determines whether a table has the one shape that Markdown writes: a `thead` of one row of `th`, then at most one `tbody` of rows of `td`, every row as wide as the first, and no cell that spans.                                                                                                                                       |
| `listElements`                 | function | `(node: ElementNode \| HTMLDocument) => readonly ElementNode[]`                                                                                                                                                                                                          | Lists the element children of an HTML node.                                                                                                                                                                                                                                                                                              |
| `separateBlocks`               | function | `(element: ElementNode \| HTMLDocument, children: readonly MarkdownProjection[]) => readonly MarkdownProjection[]`                                                                                                                                                       | Keeps the content of adjacent block elements apart where each one unwraps to inline content.                                                                                                                                                                                                                                             |
| `matchesBlockGap`              | function | `(before: BlockNode, after: BlockNode) => boolean`                                                                                                                                                                                                                       | Determines whether a blank line must stand between two blocks of one list item.                                                                                                                                                                                                                                                          |
| `matchesLooseItem`             | function | `(item: ListItemNode) => boolean`                                                                                                                                                                                                                                        | Determines whether an item makes its list loose — two of its blocks need a blank line between them, as `matchesBlockGap` reports.                                                                                                                                                                                                        |
| `matchesLooseList`             | function | `(list: ListNode) => boolean`                                                                                                                                                                                                                                            | Determines whether a list is written as a loose list — it holds `loose`, or one of its items makes it loose.                                                                                                                                                                                                                             |
| `escapeMarkdownText`           | function | `(value: string, bang: boolean, linked?: boolean, closed?: boolean) => string`                                                                                                                                                                                           | Escapes literal text so markdown syntax remains literal when rendered.                                                                                                                                                                                                                                                                   |
| `renderLinkResource`           | function | `(resource: LinkResource) => string`                                                                                                                                                                                                                                     | Renders a link address and its title so both parse back to the same text.                                                                                                                                                                                                                                                                |
| `recordMarkdownText`           | function | `(source: MarkdownSource, value: string, start: number, end: number, spans: Map<MarkdownNode, MarkdownSpan> \| undefined, nodes: InlineNode[]) => void`                                                                                                                  | Appends a nonempty text node and optionally records its original source span.                                                                                                                                                                                                                                                            |
| `scanMarkdownInline`           | function | `(source: MarkdownSource, index: number, to: number, spans: Map<MarkdownNode, MarkdownSpan> \| undefined, depth: number, emphasisBounds?: ReadonlyMap<number, EmphasisBounds>, bounds?: InlineBounds) => MarkdownInlineScan \| undefined`                                | Scans one inline construct and optionally records the spans of its nested children.                                                                                                                                                                                                                                                      |
| `walkMarkdownLines`            | function | `(lines: readonly MarkdownSource[], start: number) => Generator<number, void, unknown>`                                                                                                                                                                                  | Yields line offsets through a closable markdown scan iterator.                                                                                                                                                                                                                                                                           |
| `splitTextRuns`                | function | `(nodes: readonly InlineNode[]) => ReadonlyArray<readonly InlineNode[]>`                                                                                                                                                                                                 | Splits inline nodes into adjacent text runs and singleton non-text runs.                                                                                                                                                                                                                                                                 |
| `listChildren`                 | function | `(node: MarkdownNode) => readonly MarkdownNode[]`                                                                                                                                                                                                                        | Lists the direct children of a markdown node in traversal order.                                                                                                                                                                                                                                                                         |
| `trimLeading`                  | function | `(nodes: readonly InlineNode[]) => readonly InlineNode[]`                                                                                                                                                                                                                | Trims leading whitespace when an inline run starts with a text node.                                                                                                                                                                                                                                                                     |
| `trimTrailing`                 | function | `(nodes: readonly InlineNode[]) => readonly InlineNode[]`                                                                                                                                                                                                                | Trims trailing whitespace when an inline run ends with a text node.                                                                                                                                                                                                                                                                      |
| `computeColumnIndent`          | function | `(line: string, tab?: number) => number`                                                                                                                                                                                                                                 | Computes expanded leading indentation width in columns using `tab` column stops.                                                                                                                                                                                                                                                         |
| `stripColumnIndent`            | function | `(line: string, columns: number, tab?: number) => { readonly text: string; readonly offset: number; }`                                                                                                                                                                   | Strips up to `columns` expanded leading columns from `line`, expanding partially crossed tabs into spaces.                                                                                                                                                                                                                               |
| `isCommonMarkWhitespace`       | function | `(character: string \| undefined) => boolean`                                                                                                                                                                                                                            | Checks whether `character` is CommonMark whitespace (`undefined`, empty string, ASCII whitespace, or a Unicode `Zs` separator).                                                                                                                                                                                                          |
| `isCommonMarkPunctuation`      | function | `(character: string \| undefined) => boolean`                                                                                                                                                                                                                            | Checks whether `character` is CommonMark Unicode punctuation (ASCII punctuation or Unicode General Category `P` / `S`).                                                                                                                                                                                                                  |
| `extractSetextLevel`           | function | `(line: string) => 1 \| 2 \| undefined`                                                                                                                                                                                                                                  | Extracts a Setext heading underline (`===` -> level 1, `---` -> level 2) with up to three leading spaces and optional trailing spaces or tabs.                                                                                                                                                                                           |
| `extractListDelimiter`         | function | `(line: string) => ListDelimiter \| undefined`                                                                                                                                                                                                                           | Extracts the exact delimiter character that opens a markdown list marker (`-`, `*`, `+`, `.`, or `)`) so sibling lists with different delimiters split per CommonMark.                                                                                                                                                                   |
| `normalizeLinkLabel`           | function | `(label: string) => string`                                                                                                                                                                                                                                              | Normalizes a link label to the key that matches it to its definition.                                                                                                                                                                                                                                                                    |
| `collectEmphasisBounds`        | function | `(source: string, from: number, to: number, bounds?: InlineBounds) => ReadonlyMap<number, EmphasisBounds>`                                                                                                                                                               | Computes CommonMark emphasis and GitHub Flavored Markdown strikethrough pairing bounds across `[from, to)` in linear time using delimiter flanking, intraword `_` refusal, mod-3 rule, and `openersBottom` memoization.                                                                                                                  |
| `extractRomanOrdinal`          | function | `(token: string) => number \| undefined`                                                                                                                                                                                                                                 | Parses a canonical Roman numeral token into its 1-based ordinal (1–3999), returning `undefined` for non-Roman strings or single non-`I`/`V`/`X` letters ambiguous with alpha markers.                                                                                                                                                    |
| `unwrapLayoutSources`          | function | `(sources: readonly MarkdownSource[]) => MarkdownSource`                                                                                                                                                                                                                 | Joins wrapped layout line sources into a single paragraph source while merging soft-hyphen or trailing-hyphen word breaks and keeping original UTF-16 `MarkdownSegment` provenance.                                                                                                                                                      |
| `isLayoutLabel`                | function | `(line: string) => boolean`                                                                                                                                                                                                                                              | Checks whether `line` is a concise non-sentence layout label candidate (no URLs, no colon/dash pair separators, and no sentence-ending punctuation).                                                                                                                                                                                     |
| `extractOutlineMarker`         | function | `(source: MarkdownSource, tab?: number) => { readonly marker: OutlineMarker; readonly content: MarkdownSource; } \| undefined`                                                                                                                                           | Extracts a syntactic outline marker (`-`, `*`, `+`, `•`, `1.`, `1)`, `(1)`, `[1]`, Roman, or alphabetic) from the start of a layout line along with its expanded column indent, exact marker UTF-16 span, optional 1-based ordinal, and remaining content source.                                                                        |
| `extractSectionHeader`         | function | `(source: MarkdownSource, next?: MarkdownSource, tab?: number) => { readonly level: number; readonly marker?: MarkdownSource; readonly title: MarkdownSource; readonly consumed: 1 \| 2; } \| undefined`                                                                 | Extracts an ATX, Setext, dotted numeric, or structural division (`Part`/`Section`/`Chapter`/`Appendix`) section header from `source` (and optional underline `next`).                                                                                                                                                                    |
| `extractLayoutPair`            | function | `(source: MarkdownSource) => LayoutPair \| undefined`                                                                                                                                                                                                                    | Extracts an explicit inline key-value `LayoutPair` (`label: value`, `label :: value`, or `[label] => value` forward; `value -- label` rotated) while preserving exact UTF-16 `MarkdownSegment` provenance on both `label` and `value`.                                                                                                   |
| `matchesOuterPipeRow`          | function | `(row: MarkdownSource) => boolean`                                                                                                                                                                                                                                       | Checks whether `row` is uniformly wrapped in leading and trailing outer pipes with non-empty inner boundary cells, so bare pipe tables can safely strip outer pipes without swallowing empty leading/trailing columns.                                                                                                                   |
| `isBarePipeTableStart`         | function | `(lines: readonly MarkdownSource[], start: number) => boolean`                                                                                                                                                                                                           | Checks whether `lines` at `start` and `start + 1` open a delimiter-less pipe table (two consecutive pipe-separated rows with matching `>= 2` column counts and no GFM delimiter row or inline ledger separators).                                                                                                                        |
| `scanDelimitedRecord`          | function | `(source: MarkdownSource, offset: number, options?: CSVLayoutOptions) => { readonly cells: readonly MarkdownSource[]; readonly nextOffset: number; readonly blank: boolean; readonly lastQuoted: boolean; readonly raw: string; readonly errors: number; } \| undefined` | Scans one delimited record from `source` starting at `offset` using `@orkestrel/csv`'s `scanField`, `scanBreak`, and `advancePosition`, preserving exact UTF-16 `MarkdownSource` provenance for every unquoted and quoted field.                                                                                                         |
| `collectLayoutCommaTable`      | function | `(lines: readonly MarkdownSource[], start: number) => { readonly table: LayoutTable; readonly next: number; } \| undefined`                                                                                                                                              | Collects a contiguous comma- or tab-delimited multi-column table starting at `start` using `@orkestrel/csv`'s tokenizer (`scanDelimitedRecord`), returning the `LayoutTable` (`format: 'comma'` or `'tab'`) and next unconsumed line index when at least three rectangular rows carry a clean header and at least one numeric body cell. |
| `collectLayoutWhitespaceTable` | function | `(lines: readonly MarkdownSource[], start: number, tab?: number) => { readonly table: LayoutTable; readonly next: number; } \| undefined`                                                                                                                                | Collects a whitespace-aligned multi-column table starting at `start`, returning the `LayoutTable` and next unconsumed line index when at least two contiguous rows share aligned `>= 2`-space gutters.                                                                                                                                   |
| `collectLayoutStacked`         | function | `(lines: readonly MarkdownSource[], start: number) => { readonly stacked: LayoutStacked; readonly next: number; } \| undefined`                                                                                                                                          | Collects a vertical stacked header/value block (`LayoutStacked`), recording `interrupted: true` when label lines span across an interjected prose sentence.                                                                                                                                                                              |
| `collectLayoutPipeTable`       | function | `(lines: readonly MarkdownSource[], start: number) => { readonly table: LayoutTable; readonly next: number; }`                                                                                                                                                           | Collects a contiguous pipe-delimited table (GFM delimited or bare multi-row pipe columns) as a `LayoutTable` (`format: 'pipe'`) with exact unwrapped cell `MarkdownSource` provenance.                                                                                                                                                   |
| `collectLayoutOutline`         | function | `(lines: readonly MarkdownSource[], start: number, tab: number, spans?: Map<LayoutTreeNode, MarkdownSpan>) => { readonly outline: LayoutOutline; readonly next: number; }`                                                                                               | Collects a hierarchical run of outline items using column indentation (`indentStack`) and splits contiguous runs whenever `format` or `delimiter` changes at the active level.                                                                                                                                                           |
| `collectLayoutCard`            | function | `(lines: readonly MarkdownSource[], start: number, tab?: number) => { readonly card: LayoutCard; readonly next: number; } \| undefined`                                                                                                                                  | Collects a standalone two-line blank-line-delimited `LayoutCard` (concise label immediately above its concise value) starting at `start`, or `undefined` when boundaries or shapes differ.                                                                                                                                               |
| `listLayoutChildren`           | function | `(node: LayoutTreeNode) => readonly LayoutTreeNode[]`                                                                                                                                                                                                                    | Lists the direct structural child nodes of a `LayoutTreeNode` in traversal order.                                                                                                                                                                                                                                                        |
| `walkLayoutNodes`              | function | `(node: LayoutTreeNode, visit: (node: LayoutTreeNode) => void) => void`                                                                                                                                                                                                  | Walks every node of a `LayoutTreeNode` in pre-order depth-first sequence without risking call-stack overflow, stopping descent at `MARKDOWN_MAX_DEPTH`.                                                                                                                                                                                  |
| `flattenLayoutText`            | function | `(node: LayoutTreeNode) => string`                                                                                                                                                                                                                                       | Extracts plain text from any `LayoutTreeNode` iteratively, joining structural sections, outline entries, tables, cards, pairs, stacked blocks, code blocks, quotes, and paragraphs.                                                                                                                                                      |
| `countWhitespaceParts`         | function | `(text: string) => number`                                                                                                                                                                                                                                               | Counts the parts `text` splits into on whitespace runs, including the empty part before a leading run and after a trailing run.                                                                                                                                                                                                          |
| `matchesFinalCharacter`        | function | `(text: string, characters: string) => boolean`                                                                                                                                                                                                                          | Checks whether the last character of `text` is one of `characters`.                                                                                                                                                                                                                                                                      |
| `matchesLayoutGutter`          | function | `(line: string) => boolean`                                                                                                                                                                                                                                              | Checks whether `line` holds a column gutter of at least two spaces or tabs between visible characters.                                                                                                                                                                                                                                   |
| `scanLayoutStacked`            | function | `(lines: readonly MarkdownSource[], start: number) => { readonly stacked: LayoutStacked; readonly next: number; } \| undefined`                                                                                                                                          | Scans a vertical stacked header/value block at `start`, a line already known to open no whitespace table.                                                                                                                                                                                                                                |
| `countDelimitedFields`         | function | `(line: string, delimiter: string) => number`                                                                                                                                                                                                                            | Counts the fields `line` holds when every `delimiter` occurrence separates two fields.                                                                                                                                                                                                                                                   |
| `matchesDelimitedRow`          | function | `(line: string, delimiter: string, columns: number) => boolean`                                                                                                                                                                                                          | Checks whether `line` can open a delimited table row of `columns` fields, admitting every line that holds a quote, a carriage return, or a line feed for the tokenizer to decide.                                                                                                                                                        |

### Compilers

From [`compilers.ts`](../src/core/compilers.ts) — the class-driving half of the outbound direction. `helpers.ts` owns the pure `markdownToHTML` projection and imports no implementation class; the following compiler constructs `@orkestrel/html`'s `HTML` class, so it sits over the leaves and consumes them.

| Name                 | Kind     | Signature                        | Summary                                               |
| -------------------- | -------- | -------------------------------- | ----------------------------------------------------- |
| `renderMarkdownHTML` | function | `(node: MarkdownNode) => string` | Renders a `MarkdownNode` to sanitized canonical HTML. |

### Shapers

Declarative `ContractShape` values (from `@orkestrel/contract`) from [`shapers.ts`](../src/core/shapers.ts) — one shape compiles into a guard, coercing parser, JSON Schema, and seeded generator (the compilers live in `@orkestrel/contract`, invoked here through `createContract` in `factories.ts`). Only the non-recursive node types shape here; any type whose fields recurse into `BlockNode` / `InlineNode` / `MarkdownNode` stays guard-only (`validators.ts`, through `lazyOf`) — see [Relationship with @orkestrel/contract](#relationship-with-orkestrelcontract).

| Name                 | Kind  | Signature                                                                                                                                                                                                                                                                                                                                                                     | Summary                                                                                                                                                                                                                 |
| -------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `textRunShape`       | const | `import("@orkestrel/contract").ObjectShape<{ element: import("@orkestrel/contract").LiteralShape<readonly ["text"]>; value: import("@orkestrel/contract").StringShape; }, false>`                                                                                                                                                                                             | Describes the shape of a `TextRun` — a plain-text leaf inline run.                                                                                                                                                      |
| `codeSpanShape`      | const | `import("@orkestrel/contract").ObjectShape<{ element: import("@orkestrel/contract").LiteralShape<readonly ["code"]>; value: import("@orkestrel/contract").StringShape; }, false>`                                                                                                                                                                                             | Describes the shape of a `CodeSpanNode` — an inline code span (\`\` \`code\` \`\`).                                                                                                                                     |
| `htmlTagShape`       | const | `import("@orkestrel/contract").ObjectShape<{ element: import("@orkestrel/contract").LiteralShape<readonly ["tag"]>; value: import("@orkestrel/contract").StringShape; }, false>`                                                                                                                                                                                              | Describes the shape of an `HTMLTagNode`.                                                                                                                                                                                |
| `htmlBlockShape`     | const | `import("@orkestrel/contract").ObjectShape<{ element: import("@orkestrel/contract").LiteralShape<readonly ["html"]>; value: import("@orkestrel/contract").StringShape; }, false>`                                                                                                                                                                                             | Describes the shape of an `HTMLBlockNode`.                                                                                                                                                                              |
| `lineBreakShape`     | const | `import("@orkestrel/contract").ObjectShape<{ element: import("@orkestrel/contract").LiteralShape<readonly ["break"]>; }, false>`                                                                                                                                                                                                                                              | Describes the shape of a `LineBreakNode` — a GFM hard line-break leaf.                                                                                                                                                  |
| `codeBlockShape`     | const | `import("@orkestrel/contract").ObjectShape<{ element: import("@orkestrel/contract").LiteralShape<readonly ["fence"]>; lang: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; meta: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; code: import("@orkestrel/contract").StringShape; }, false>` | Describes the shape of a `CodeBlockNode` — a fenced code block. `lang` is optional (absent when the opening fence carries no info-string), and `meta` is optional (absent when the info string holds one word at most). |
| `thematicBreakShape` | const | `import("@orkestrel/contract").ObjectShape<{ element: import("@orkestrel/contract").LiteralShape<readonly ["rule"]>; }, false>`                                                                                                                                                                                                                                               | Describes the shape of a `ThematicBreakNode` — a horizontal rule. Carries no fields beyond its `element` discriminant.                                                                                                  |
| `tableAlignShape`    | const | `import("@orkestrel/contract").LiteralShape<readonly ["left", "right", "center"]>`                                                                                                                                                                                                                                                                                            | Describes the shape of a `TableAlign` — the per-column GFM table alignment literal. Absence is no member of it, so the shape refuses the `null` a bare `---` delimiter takes in a `TableNode`'s `align` list.           |
| `listItemMatchShape` | const | `import("@orkestrel/contract").ObjectShape<{ ordered: import("@orkestrel/contract").BooleanShape; start: import("@orkestrel/contract").NumberShape; content: import("@orkestrel/contract").StringShape; indent: import("@orkestrel/contract").NumberShape; marker: import("@orkestrel/contract").NumberShape; }, false>`                                                      | Describes the shape of `ListItemMatch` — the parsed parts of a single list-item line the block phase's list detector returns. Fully non-recursive (no nested node fields), so every field shapes directly.              |

### Validators

Node guards, from [`validators.ts`](../src/core/validators.ts). The `is{Element}Node` guards narrow an already-parsed `MarkdownNode` by its `element` tag; the from-unknown guards (`isInlineNode` / `isBlockNode` / `isMarkdownNode` / `isMarkdownDocument`) instead validate an arbitrary `unknown` value against the full node shape, composed from `@orkestrel/contract` combinators. Two distinct guard families: the **from-unknown boundary guards** (`isInlineNode` / `isBlockNode` / `isMarkdownNode` / `isMarkdownDocument`) take `unknown` and validate an entire untrusted value from scratch; the **narrowing guards** (`is{Element}Node`, for example `isTableNode`) take an already-typed `MarkdownNode` and narrow it to one member of the union by its `element` tag — they assume the value is already a valid node shape. The line and character structural predicates the parser tests raw strings with narrow nothing, so they are pure leaves in `helpers.ts` (§ [Helpers](#helpers)).

| Name                   | Kind     | Signature                                           | Summary                                                                                                                                                                                                        |
| ---------------------- | -------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `isHeadingNode`        | function | `(node: MarkdownNode) => node is HeadingNode`       | Determines whether a node is a heading block.                                                                                                                                                                  |
| `isParagraphNode`      | function | `(node: MarkdownNode) => node is ParagraphNode`     | Determines whether a node is a paragraph block.                                                                                                                                                                |
| `isListNode`           | function | `(node: MarkdownNode) => node is ListNode`          | Determines whether a node is a list block.                                                                                                                                                                     |
| `isTableNode`          | function | `(node: MarkdownNode) => node is TableNode`         | Determines whether a node is a GFM table block.                                                                                                                                                                |
| `isCodeBlockNode`      | function | `(node: MarkdownNode) => node is CodeBlockNode`     | Determines whether a node is a fenced code block.                                                                                                                                                              |
| `isBlockquoteNode`     | function | `(node: MarkdownNode) => node is BlockquoteNode`    | Determines whether a node is a blockquote block.                                                                                                                                                               |
| `isDefinitionNode`     | function | `(node: MarkdownNode) => node is DefinitionNode`    | Determines whether a node is a link reference definition.                                                                                                                                                      |
| `isThematicBreakNode`  | function | `(node: MarkdownNode) => node is ThematicBreakNode` | Determines whether a node is a thematic break (horizontal rule) block.                                                                                                                                         |
| `isTextRun`            | function | `(node: MarkdownNode) => node is TextRun`           | Determines whether a node is a plain text run.                                                                                                                                                                 |
| `isStrikeNode`         | function | `(node: MarkdownNode) => node is StrikeNode`        | Determines whether a node is a struck run (`~struck~` / `~~struck~~`).                                                                                                                                         |
| `isEmphasisNode`       | function | `(node: MarkdownNode) => node is EmphasisNode`      | Determines whether a node is an emphasis run (`*em*` / `**strong**`).                                                                                                                                          |
| `isCodeSpanNode`       | function | `(node: MarkdownNode) => node is CodeSpanNode`      | Determines whether a node is an inline code span.                                                                                                                                                              |
| `isLineBreakNode`      | function | `(node: MarkdownNode) => node is LineBreakNode`     | Determines whether a node is a GFM hard line break.                                                                                                                                                            |
| `isLinkNode`           | function | `(node: MarkdownNode) => node is LinkNode`          | Determines whether a node is a link.                                                                                                                                                                           |
| `isImageNode`          | function | `(node: MarkdownNode) => node is ImageNode`         | Determines whether a node is an image.                                                                                                                                                                         |
| `isHTMLBlockNode`      | function | `(node: MarkdownNode) => node is HTMLBlockNode`     | Determines whether a node is a raw HTML block.                                                                                                                                                                 |
| `isHTMLTagNode`        | function | `(node: MarkdownNode) => node is HTMLTagNode`       | Determines whether a node is a raw inline HTML tag.                                                                                                                                                            |
| `isInlineNode`         | const    | `Guard<InlineNode>`                                 | Determines whether an arbitrary value is a valid `InlineNode` — a text run, emphasis, strike, code span, hard break, link, image, or raw HTML tag, recursively validated.                                      |
| `isBlockNode`          | const    | `Guard<BlockNode>`                                  | Determines whether an arbitrary value is a valid `BlockNode` — a heading, paragraph, list, table, code block, blockquote, thematic break, link reference definition, or raw HTML block, recursively validated. |
| `isMarkdownNode`       | const    | `Guard<MarkdownNode>`                               | Determines whether an arbitrary value is a valid `MarkdownNode` — the `MarkdownDocument` root, a `BlockNode`, a `ListItemNode`, or an `InlineNode`, recursively validated.                                     |
| `isMarkdownDocument`   | const    | `Guard<MarkdownDocument>`                           | Determines whether an arbitrary value is a valid `MarkdownDocument` — the parsed-AST root `parseMarkdown` returns, recursively validated.                                                                      |
| `isMarkdownSource`     | const    | `Guard<MarkdownSource>`                             | Determines whether an arbitrary value is a valid `MarkdownSource` carrying derived text and original-string UTF-16 segment descriptors.                                                                        |
| `isOutlineMarker`      | const    | `Guard<OutlineMarker>`                              | Determines whether an arbitrary value is a valid `OutlineMarker`.                                                                                                                                              |
| `isLayoutOutlineEntry` | const    | `Guard<LayoutOutlineEntry>`                         | Determines whether an arbitrary value is a valid `LayoutOutlineEntry`.                                                                                                                                         |
| `isLayoutStackedEntry` | const    | `Guard<LayoutStackedEntry>`                         | Determines whether an arbitrary value is a valid `LayoutStackedEntry`.                                                                                                                                         |
| `isLayoutSection`      | const    | `Guard<LayoutSection>`                              | Determines whether an arbitrary value is a valid `LayoutSection`.                                                                                                                                              |
| `isLayoutOutline`      | const    | `Guard<LayoutOutline>`                              | Determines whether an arbitrary value is a valid `LayoutOutline`.                                                                                                                                              |
| `isLayoutTable`        | const    | `Guard<LayoutTable>`                                | Determines whether an arbitrary value is a valid `LayoutTable`.                                                                                                                                                |
| `isLayoutCard`         | const    | `Guard<LayoutCard>`                                 | Determines whether an arbitrary value is a valid `LayoutCard`.                                                                                                                                                 |
| `isLayoutPair`         | const    | `Guard<LayoutPair>`                                 | Determines whether an arbitrary value is a valid `LayoutPair`.                                                                                                                                                 |
| `isLayoutStacked`      | const    | `Guard<LayoutStacked>`                              | Determines whether an arbitrary value is a valid `LayoutStacked`.                                                                                                                                              |
| `isLayoutParagraph`    | const    | `Guard<LayoutParagraph>`                            | Determines whether an arbitrary value is a valid `LayoutParagraph`.                                                                                                                                            |
| `isLayoutCode`         | const    | `Guard<LayoutCode>`                                 | Determines whether an arbitrary value is a valid `LayoutCode`.                                                                                                                                                 |
| `isLayoutQuote`        | const    | `Guard<LayoutQuote>`                                | Determines whether an arbitrary value is a valid `LayoutQuote`.                                                                                                                                                |
| `isLayoutRule`         | const    | `Guard<LayoutRule>`                                 | Determines whether an arbitrary value is a valid `LayoutRule`.                                                                                                                                                 |
| `isLayoutNode`         | const    | `Guard<LayoutNode>`                                 | Determines whether an arbitrary value is a valid `LayoutNode` across every union member.                                                                                                                       |
| `isLayoutDocument`     | const    | `Guard<LayoutDocument>`                             | Determines whether an arbitrary value is a valid `LayoutDocument`.                                                                                                                                             |

### Classes

The implementing classes from [`Markdown.ts`](../src/core/Markdown.ts) and
[`MarkdownLineIterator.ts`](../src/core/MarkdownLineIterator.ts) — `Markdown` is documented in full
under its own heading following this table.

| Name                   | Kind  | Signature                                                                | Summary                                                                                                                                                                                                               |
| ---------------------- | ----- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Markdown`             | class | `new (input: string \| MarkdownDocument) => MarkdownInterface`           | Wraps a typed `MarkdownDocument` AST as a stateful, parsed markdown document with the query (`find` / `filter` / `reduce` / iteration), rewrite (`map`), fold, and streaming operations `MarkdownInterface` declares. |
| `MarkdownLineIterator` | class | `new (indices: IteratorObject<number>) => MarkdownLineIteratorInterface` | Keeps a block parse's line cursor and its unconsumed lookahead.                                                                                                                                                       |

### `Markdown`

A stateful, parsed markdown workspace, constructed from a markdown `string` (runs `parseMarkdown`) or an already-parsed `MarkdownDocument` (adopted as-is, not re-validated). Exposes its AST through the `readonly document` member (documented here in Surface prose, per the `ContractInterface` precedent, alongside `walk` — both are part of the documented surface even though `document` carries no row in the following [`## Methods`](#methods) table, which lists only call-signature members). `walk` is the deep traversal — a lazy, depth-first, pre-order, root-inclusive generator over every node; its sync `for (const node of markdown.walk())` surface is also consumable by `for await (const node of markdown.walk())` (JavaScript accepts a sync iterable in a `for await`), so an async pipeline needs no separate iterator. Contrast with `stream`: `walk` is deep (every node) and sync; `stream` is shallow (top-level blocks only) and backpressure-respecting. Immutable — `map` never mutates the stored AST, it returns a new `Markdown`. See [`## Methods`](#methods) for its public call-signature surface.

### Factories

From [`factories.ts`](../src/core/factories.ts).

| Name                          | Kind     | Signature                                                  | Summary                                                                                                                                                                                   |
| ----------------------------- | -------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMarkdown`              | function | `(input: string \| MarkdownDocument) => MarkdownInterface` | Creates a stateful markdown handle from a markdown string or an already-parsed `MarkdownDocument` — a typed AST plus the query, rewrite, and fold operations `MarkdownInterface` exposes. |
| `createTextContract`          | function | `() => ContractInterface<TextRun>`                         | Compiles the `textRunShape` into a `ContractInterface` for `TextRun` — a guard, coercing parser, JSON Schema, and seeded generator from one shape declaration.                            |
| `createCodeSpanContract`      | function | `() => ContractInterface<CodeSpanNode>`                    | Compiles the `codeSpanShape` into a `ContractInterface` for `CodeSpanNode` — a guard, coercing parser, JSON Schema, and seeded generator from one shape declaration.                      |
| `createLineBreakContract`     | function | `() => ContractInterface<LineBreakNode>`                   | Compiles the `lineBreakShape` into a `ContractInterface` for `LineBreakNode`.                                                                                                             |
| `createCodeBlockContract`     | function | `() => ContractInterface<CodeBlockNode>`                   | Compiles the `codeBlockShape` into a `ContractInterface` for `CodeBlockNode` — a guard, coercing parser, JSON Schema, and seeded generator from one shape declaration.                    |
| `createThematicBreakContract` | function | `() => ContractInterface<ThematicBreakNode>`               | Compiles the `thematicBreakShape` into a `ContractInterface` for `ThematicBreakNode` — a guard, coercing parser, JSON Schema, and seeded generator from one shape declaration.            |

## Methods

The public methods of each behavioral interface — one table per type, keyed by its backticked name. The `readonly document` member is Surface-documented earlier, not listed here — this table lists exactly `MarkdownInterface`'s call-signature members.

#### `MarkdownInterface`

| Method   | Returns                                   | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `walk`   | `Generator<MarkdownNode>`                 | Returns the deep traversal — a lazy, depth-first, pre-order, root-inclusive `Generator` over every `MarkdownNode` in the document. The sync `for (const node of markdown.walk())` surface is also consumable by `for await (const node of markdown.walk())` (JavaScript accepts a sync iterable in a `for await`), so async pipelines need no separate iterator. Contrast with `stream`: `walk` is deep, every-node, and sync; `stream` is shallow (top-level blocks only) and backpressure-respecting. |
| `find`   | `T \| MarkdownNode \| undefined`          | Finds the first node (depth-first, pre-order) narrowed by a type guard, and returns `undefined` when no node matches; a second overload takes a plain predicate.                                                                                                                                                                                                                                                                                                                                        |
| `filter` | `readonly T[] \| readonly MarkdownNode[]` | Collects every node (depth-first, pre-order) narrowed by a type guard; a second overload takes a plain predicate.                                                                                                                                                                                                                                                                                                                                                                                       |
| `span`   | `MarkdownSpan \| undefined`               | Reads the region of the original markdown string a node was produced from.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `map`    | `MarkdownInterface`                       | Rewrites the AST bottom-up (copy-on-write) and returns a new `MarkdownInterface`.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `reduce` | `T`                                       | Folds the AST depth-first, pre-order into an accumulator through a reducer callback.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `fold`   | `T`                                       | Runs a total catamorphism over the document using a `MarkdownHandlerMap` table.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `stream` | `ReadableStream<BlockNode>`               | Returns a web-standard `ReadableStream` over the document's top-level block nodes (shallow, source order) — a lazy, pull-based, backpressure-respecting source. A fresh, independently-replayable stream every call; never mutates the document.                                                                                                                                                                                                                                                        |

#### `MarkdownLineIteratorInterface`

| Method | Returns                             | Summary                                                                          |
| ------ | ----------------------------------- | -------------------------------------------------------------------------------- |
| `next` | `IteratorResult<number, undefined>` | Returns the lookahead step and advances the underlying iterator by one position. |

## The AST model

Every node is plain, readonly data with no behavior — a discriminated union keyed by `element` (never `kind` / `type`). Block nodes and inline nodes:

- **Block nodes** (`BlockNode`) carry document structure: `heading`, `paragraph`, `list` (of `entry` nodes), `table`, `fence`, `blockquote`, `rule`, `definition`, `html` (verbatim raw HTML). A `MarkdownDocument` is the root — `{ element: 'document', children: readonly BlockNode[] }`.
- **Inline nodes** (`InlineNode`) carry the inline content of a heading / paragraph / list item / table cell: `text`, `emphasis` (nests further inline children — `**bold _and italic_**` is a strong node wrapping a text node and an emphasis node), `strike` (struck text between one or two tildes, which nests the same way), `code` (verbatim, no inner markdown), `break` (a GFM hard line break), `link` (nests inline children for its text), `image`, and `tag` (one verbatim raw HTML tag).

Recursion in the AST is structural, not incidental: a `blockquote`'s `children` re-parse the de-quoted lines as blocks (so quotes nest), a `list`'s `items` each carry `BlockNode[]` (so a nested list is a `list` block inside an `entry` node's children), and `emphasis` / `strike` / `link` / `image` nest `InlineNode[]`. `MarkdownNode` is the exhaustive union every projection's `switch` covers: `MarkdownDocument | BlockNode | ListItemNode | InlineNode`.

### Task items

An `entry` node holds `checked` when its first block is a paragraph that opens with `[ ]`, `[x]`, or `[X]`, then white space and content. The marker is no part of the paragraph's text or span. `renderMarkdownHTML` writes the box as a disabled `input` before the content, in the first `p` when the list is loose. A checkbox that marks no item, such as one in a paragraph or alone in its item, is raw HTML in both directions. A caller that sanitizes on its own must name `input` in `elements` to keep the box.

```ts
import {
	htmlToMarkdown,
	parseMarkdown,
	renderMarkdown,
	renderMarkdownHTML,
} from '@orkestrel/markdown'
import { parseDocument } from '@orkestrel/html'

const document = parseMarkdown('- [ ] Weigh\n- [X] Load')

renderMarkdown(document) // '- [ ] Weigh\n- [x] Load'
renderMarkdownHTML(document)
// '<ul><li><input type="checkbox" disabled> Weigh</li><li><input type="checkbox" checked disabled> Load</li></ul>'

const page = parseDocument('<ul><li><input type="checkbox" checked> Weigh</li></ul>')
renderMarkdown(htmlToMarkdown(page)) // '- [x] Weigh'
```

### Loose and tight lists

A `ListNode` holds `loose: true` when a blank line stands between two of its items, or between two blocks of one item, as section 5.3 of CommonMark 0.31.2 defines it. A tight list holds no `loose`. A blank line inside a nested list, a quote, or a code block counts for that block alone.

- `renderMarkdownHTML` writes each paragraph of a loose list in a `p`, and the paragraphs of a tight list without one.
- `renderMarkdown` writes one blank line between the items and the blocks of a loose list, and none in a tight list.
- `htmlToMarkdown` reads a list as loose when a paragraph of an item stands in a `p`. A list of one item that holds one block has no place for the blank line, so it reads as tight.

An item of a tight list can hold several blocks, such as a paragraph and a nested list. Two blocks that read apart only with a blank line between them, such as two paragraphs, make the list loose in every function, whatever the node holds. `matchesLooseItem` reports them.

```ts
import {
	htmlToMarkdown,
	parseMarkdown,
	renderMarkdown,
	renderMarkdownHTML,
} from '@orkestrel/markdown'
import { parseDocument } from '@orkestrel/html'

renderMarkdownHTML(parseMarkdown('- Weigh\n- Load')) // '<ul><li>Weigh</li><li>Load</li></ul>'
renderMarkdownHTML(parseMarkdown('- Weigh\n\n- Load'))
// '<ul><li><p>Weigh</p></li><li><p>Load</p></li></ul>'

const loose = parseDocument('<ul><li><p>Weigh</p></li><li><p>Load</p></li></ul>')
renderMarkdown(htmlToMarkdown(loose)) // '- Weigh\n\n- Load'
```

### Images and hard breaks

An `ImageNode` carries its destination in `src` and its alternative content in `children`, exactly as a `LinkNode` carries `href` and its text — an image is a link that renders its target rather than pointing at it, and giving alt text the same inline children a link's text has means `walk`, `filter`, `map`, `fold`, and `flattenText` reach it without a special case. HTML's `alt` is a flat attribute, so the two directions meet in the middle: `markdownToHTML` writes `alt` from `flattenText`, and `htmlToMarkdown` reads `alt` back into a single text child. An `img` with a `width` or a `height` stays raw HTML, because image syntax holds no size.

A syntax hazard comes with each of them. An image is written `![alt](src)`, which is a `!` immediately followed by link syntax — so a `text` node that ends in `!` directly before a link would re-parse as an image it never was, and `renderMarkdown` backslash-escapes exactly that `!` and no other. A hard break is written as two trailing spaces before a newline, which is invisible and fragile: a break at either edge of a run has no line to end, a run of breaks reads as the blank line that would end the paragraph, and adjacent whitespace is eaten by line trimming. `renderMarkdown` writes what the AST holds, so keeping a break writable is the producer's job: `normalizeInlines` is the shared leaf that trims breaks into the one shape markdown can carry. In a run of breaks the first one ends the line, and each later one is a raw `<br>`. Where the target is a single line (a table cell, or a heading of level 3 to 6), every break is a raw `<br>` and every line feed is a space. The inbound projection runs every inline run through it for exactly that reason.

### Alignment and absence

`TableAlign` is `'left' | 'right' | 'center'` — three real GFM delimiter forms, and nothing else. A column that declares no alignment is an absence, not another mode, and the two places absence appears differ because their containers differ:

- `TableNode.align` is positional — one entry per column, in column order — and JSON cannot carry `undefined` inside an array without changing the array's length on a round trip. It uses `null`, which is also the honest reading of the source: GFM's bare `---` is an explicit "no alignment here" marker written by the author, not an omitted field.
- `MarkdownCell.align` is a plain optional property on one cell, so absence is `undefined` there, per the ordinary rule.

`renderMarkdownHTML` emits an `align` attribute only for those literals; a `null` column emits no attribute at all. `renderMarkdown` writes `:---` / `---:` / `:---:` for them and a bare `---` for `null`, so the delimiter row round-trips exactly.

## The parse pipeline

`parseMarkdown(markdown)` runs its phases in order:

1. **Block phase** — splits the document into lines (`splitLines`, CRLF/CR normalized) and walks them, detecting fences, thematic breaks, ATX headings, blockquotes, raw HTML blocks, GFM tables, and lists (`parseBlocks`, `collectTable`, `collectList`); anything left over collects into a paragraph. `startsBlock` lets a new block interrupt a paragraph without a separating blank line.
2. **Inline phase** — each block's raw text runs through `scanInline` (backslash escapes, code spans, links, images, bare addresses, raw HTML tags, emphasis, struck text, and the two-trailing-space hard break) through `parseInline`, then `coalesceText` merges adjacent text runs.

**A bare address is a link.** Text that opens with `http://`, `https://`, or `www.`, and an electronic mail address, parses to the `link` node that the same address between `<` and `>` gives. `www.` gains `http://` in `href`, and a mailbox gains `mailto:`. The address stands at the start of the text or after white space, `*`, `_`, `~`, or `(`, needs a domain with a period, and leaves its trailing punctuation outside. Link text, the alternative content of an image, code, and raw HTML hold no bare address. Write a backslash before the `:`, the `.` of `www.`, or the `@` to keep one as text. Unlike section 6.9 of GitHub Flavored Markdown, a mailbox whose last domain label starts with a digit, such as `vite@8.4.6`, stays text.

**Lines carry coordinates, not only text.** `splitLines` returns a `MarkdownSource` per line rather than a bare string: `{ text, segments }`, where `text` is the line a parser reads and `segments` are the `MarkdownSegment` runs mapping that text back to the original string. Each run is `{ offset, start, end }` — `offset` addresses `text`, `start` and `end` address the original, and the run's original length derives from `end - start` rather than being stored beside them. Every strip, trim, and join the block phase performs (`sliceSource`, `trimSource`, `stripQuote`, `joinSources`, `normalizeParagraphLine`, `splitTableSources`) narrows or remaps those runs instead of discarding them, so `projectMarkdownSpan` turns a derived range back into an original one by resolving the range's two boundaries against those runs. It reports `undefined` when either boundary lands in a position the runs leave uncovered: joining two abutting regions with a separator leaves that separator's derived position uncovered. It bridges an uncovered interior when both boundaries resolve. That is what lets provenance be read off the source rather than reconstructed from node values, which would be wrong the moment a value differs from its spelling (§ [Source provenance](#source-provenance)).

`new Markdown(markdown)` (or `createMarkdown(markdown)`) calls `parseMarkdownProvenance` internally and stores the resulting document as its `document`, alongside the span map `span` reads back. `markdownToHTML(node)`, `renderMarkdownHTML(node)`, and `renderMarkdown(node)` are **separate**, downstream, standalone projections out of an AST — never fused into parsing, so a caller can inspect, transform, or fold the AST (through `Markdown`'s `find` / `filter` / `map` / `reduce` / `fold`) before ever calling one, or never call one at all. `htmlToMarkdown(node)` is the standalone projection in, and produces the same `MarkdownDocument` shape `parseMarkdown` does, so everything downstream of a parse works identically on a projection.

**Total / never-throw.** `parseMarkdown`, `markdownToHTML`, `renderMarkdownHTML`, `renderMarkdown`, and `htmlToMarkdown` are all total functions: malformed markdown degrades to literal text (an unterminated `**` stays literal, a broken table falls back to a paragraph) rather than throwing, and malformed, cyclic, or pathologically deep HTML degrades rather than throwing. Inline scanning is index-based, so it is linear-time — no ReDoS on untrusted input. A table that has added more than `TABLE_PAD_LIMIT` empty cells to its short rows ends before its next row.

### Depth degrade semantics

`MARKDOWN_MAX_DEPTH` (`64`) bounds several independent recursions, each degrading to a fixed, cheap fallback instead of recursing further:

- **Block recursion** (blockquote / list nesting, `parsers.ts`'s `parseBlocks`) — past the cap, the remaining lines collapse into **one literal paragraph** containing those lines joined by `\n`, instead of continuing to parse nested structure.
- **Inline recursion** (`scanInline` and `scanInlineSource`) — the engine recurses into `scanInlineSource` itself for a link's text, an image's alternative content, and the children of an emphasis or a struck run, incrementing `depth` at each descent. Past the cap, the scan window is not scanned for markup at all; it emits as a **single literal text node**.
- **`markdownToHTML` / `renderMarkdownHTML` recursion** — a node whose content would stand inside the last level yields a text node of its `flattenText` words. A table reserves the four levels its `thead` / `tbody` / `tr` / cell scaffolding costs, and a code block reserves the two its `pre > code` costs, so generated structure is charged to the same budget as authored structure and cannot exceed the cap. The internal `switch` also carries a `default` arm, so a fabricated node with an `element` outside the exhaustive set (outside the type system, for example through an untyped/deserialized value) contributes nothing rather than `undefined` — the projection is total even against an untrusted `MarkdownNode`.
- **`renderMarkdown` recursion** — at the cap, a node yields its escaped `flattenText` words, then each definition it holds, written whole.
- **`walkMarkdownNodes`, `foldMarkdownTree`, and `flattenText`** — no cap; only a node that contains itself ends the descent.
- **`rewriteMarkdownDocument` / `Markdown.map` recursion** — the same cap, because `map` delegates to `rewriteMarkdownDocument`: at the cap, the subtree is passed through unchanged (by reference — not rebuilt, and `rewrite` is not invoked on it) instead of recursing further, so a pathologically deep adopted document cannot exhaust the call stack.
- **`htmlToMarkdown` recursion — the one inherited cap.** This is the only recursion here markdown does not own: the fold is `@orkestrel/html`'s `foldNode`, so its depth bound is html's own cap (`64`). Nesting past it truncates on html's side before markdown ever sees the content, and because the projected chain can end a level or two deeper than `MARKDOWN_MAX_DEPTH`, `renderMarkdown` may then truncate the result a second time. Deeply nested HTML is therefore bounded by html's cap on the fold and then by `renderMarkdown`'s own, in sequence rather than by a single cap: the anchor law that follows holds within the depth budget, and beyond it only totality is promised.

Together these bound pathological or untrusted input (deeply nested blockquotes, runaway emphasis, deeply nested untrusted ASTs) so no parsing, projecting, or writing function can ever exhaust the call stack.

## Source provenance

A parse records the region of the source each node was produced from, and the `Markdown` instance
that ran the parse reads those regions back through `span`:

```ts
import { Markdown, isHeadingNode } from '@orkestrel/markdown'

const source = '# Title\n\nA **bold** word.'
const markdown = new Markdown(source)

const heading = markdown.find(isHeadingNode)
const region = heading === undefined ? undefined : markdown.span(heading)
region // { start: 0, end: 7 }
if (region !== undefined) source.slice(region.start, region.end) // '# Title'
```

These rules fix what a region means, and every one of them is about the string the instance was
constructed from:

- **A region addresses the original constructor string**, never the line text a later phase walks.
  `source.slice(region.start, region.end)` returns the original source the node was produced from,
  which is not the node's value: the region carries the syntax the value drops and the characters
  that normalization removed.
- **A region is half-open and counted in UTF-16 code units** — `start` inclusive, `end` exclusive.
  Its length derives from `end - start`; no length member exists to drift from the two offsets.
- **A parsed node covers the source it was produced from**, markers included, and sometimes more.
  The heading in the preceding fence starts at `0`, not at `2` where its text starts, and an
  emphasis node covers its `**` delimiters. A text node can also cover source its value drops: in
  `'a \nb'` the inline phase drops the trailing space, so the text node's `value` is `a\nb`
  while its region is `{ start: 0, end: 4 }` — the whole `a \nb`, trimmed space included.
- **A one-source rewrite keeps its source's region through `map`.** A node the handler replaced
  from one input node reports that input's region; a rebuilt ancestor reports its original's.
- **A node with no region in this handle reports `undefined`** — a foreign node, every node of an
  adopted document, and a rewrite output the handler built fresh from separate source nodes.

**A region always slices the constructor string verbatim; the derived text a phase reads does not.**
`splitLines` treats `\r\n` and a lone `\r` as terminators and drops them with the line boundary, so
a region can span a terminator the derived text no longer holds — that is what the separator segment
`joinSources` records is for. Inside a line the phases rewrite derived text too:
`normalizeParagraphLine` trims leading spaces, `splitTableSources` turns an escaped `\|` into one
`|`, and the inline scan decodes every escape into the node's `value`. Each rewrite keeps the
original coordinates of what it retained, so a region still slices the constructor string verbatim
while the value it belongs to does not match that slice. Read provenance off the source; never
reconstruct it from a node value.

```ts
import { Markdown, isTextRun } from '@orkestrel/markdown'

const source = 'a \\* b *c*'
const markdown = new Markdown(source)

const [text] = markdown.filter(isTextRun)
text?.value // 'a * b ' — the escape decoded
const region = text === undefined ? undefined : markdown.span(text)
region // { start: 0, end: 7 } — the region slices the spelling `a \* b `, not the value
```

**`parseMarkdownProvenance` is the handle-free entry point.** It returns the document and the
operation-owned span map together, so a caller that wants coordinates without a `Markdown` instance
gets the document and the map from one parse. `parseMarkdown` is its document projection, and constructing a `Markdown`
from a string runs it once and copies the map into the instance.

```ts
import { parseMarkdownProvenance } from '@orkestrel/markdown'

const [document, spans] = parseMarkdownProvenance('# Title\n\nA **bold** word.')
spans.get(document) // { start: 0, end: 25 } — the whole input
```

The map is keyed by node identity, so it addresses that document's nodes and no other. Two
instances over the same text hold independent maps, and a node from one reports `undefined` in the
other.

**A rewrite carries regions forward through its derivations.** `rewriteMarkdownDocument` returns a
`MarkdownDerivation`, and `map` resolves each output node against the source instance's map in a
fixed order: an output identity that already holds a region keeps it, an output derived from one
input node takes that input's region, and anything else takes none. The resolution reads the direct
input the rewrite named for that output and stops there — it never follows a second derivation edge
back into an earlier rewrite's input.

```ts
import { Markdown, isTextRun } from '@orkestrel/markdown'

const markdown = new Markdown('# Hi\n\nText.')
const lowered = markdown.map((node) =>
	node.element === 'text' ? { element: 'text', value: node.value.toLowerCase() } : node,
)

const [first] = lowered.filter(isTextRun)
first?.value // 'hi'
const region = first === undefined ? undefined : lowered.span(first)
region // { start: 2, end: 4 } — where `Hi` sits in the original source
```

**Where provenance stops, and why.** An adopted document, the inbound projection, and a rewrite
output that holds no region of its own and was assembled from separate sources each report
`undefined` rather than an approximate region, because an approximate region is worse than none — it
claims the author wrote something they did not:

- **An adopted document.** `new Markdown(document)` parsed no string, so no coordinates exist to
  report. Adoption keeps the tree by reference and starts with an empty map, including where those
  nodes are shared with an instance that does have regions.
- **The inbound projection.** `htmlToMarkdown` folds an HTML node, which carries no markdown
  coordinates, so nothing it emits has a region — a paragraph `mergeProjections` synthesizes from a
  run of pending siblings least of all. That paragraph has no single source even in principle: it
  was assembled from an HTML wrapper's children, not written as a paragraph anywhere.
- **A rewrite output assembled from separate sources, where that output holds no region of its
  own.** A node the handler built fresh and returned for several input nodes is covered by no single
  region of the original, so `map` resolves it to `undefined`. An identity that already carries a
  region is the exception: returning an existing spanned node for several inputs keeps that node's
  own region, because own-region resolution runs first.

```ts
import { Markdown, htmlToMarkdown, isTextRun } from '@orkestrel/markdown'
import { parseDocument as parseHTML } from '@orkestrel/html'

const imported = new Markdown(htmlToMarkdown(parseHTML('<div>text<p>para</p></div>')))
imported.span(imported.document) // undefined — adopted, and projected from HTML

const markdown = new Markdown('a *b* c')
const joined = { element: 'text', value: 'joined' } as const
const merged = markdown.map((node) => (node.element === 'text' ? joined : node))
const [text] = merged.filter(isTextRun)
text === undefined ? undefined : merged.span(text) // undefined — one output, separate sources
```

`span` builds its return value fresh on every call, so a caller who mutates the object it hands
back changes nothing the next call reports.

### Coordinates inside a line

The block phase carries `MarkdownSource` values rather than strings (§ [The parse
pipeline](#the-parse-pipeline)), and the inline engine has an offset-bearing entry point of its own.
`scanInlineSource` runs the same scan `scanInline` does and records each node it emits into a
recorder the caller owns:

```ts
import { scanInlineSource, splitLines } from '@orkestrel/markdown'
import type { MarkdownNode, MarkdownSpan } from '@orkestrel/markdown'

const [line] = splitLines('> a *b*')
const spans = new Map<MarkdownNode, MarkdownSpan>()
const nodes = line === undefined ? [] : scanInlineSource(line, 2, line.text.length, spans, 0)

const [text, emphasis] = nodes
text === undefined ? undefined : spans.get(text) // { start: 2, end: 4 } — `a `
emphasis === undefined ? undefined : spans.get(emphasis) // { start: 4, end: 7 } — `*b*`
```

Every coordinate leaf is exported for the same reason the projection leaves are: a caller writing
their own block or inline phase over the same lines needs `sliceSource`, `trimSource`,
`joinSources`, `normalizeParagraphLine`, `splitTableSources`, and `projectMarkdownSpan` to keep coordinates
the way the shipped phases do.

## Sanitization policy

There is one URL floor here, and markdown does not own it. `@orkestrel/html` owns HTML escaping, scheme judgement, and the sanitize floor; this package holds no escaper, no scheme list, and no sanitizer of its own, and composes with html's instead. A second copy would be a second thing to keep correct, and the failure mode of a sanitizer that has drifted from the one it was copied from is silent.

**`renderMarkdownHTML` sanitizes, unconditionally.** It takes one argument and exposes no options, so there is no call shape that emits unsanitized HTML by accident:

```text
markdownToHTML(node) → new HTML(document).sanitize({
  attributes: MARKDOWN_ATTRIBUTES,
  elements: MARKDOWN_ELEMENTS,
}) → renderHTML(document)
```

Only the middle step judges anything. `markdownToHTML` is deliberately inert: it leaves text literal, and destinations and the attributes of raw HTML unsanitized, so that the projection stays a pure AST-to-AST mapping and a caller who wants a different policy can supply one. Its document can hold an event handler or a `javascript:` address that the source wrote, so never serialize it for a browser without `sanitize`. The full refusal list of html's floor — the always-stripped attributes, the removed elements, and the hard-banned schemes — is [`guides/html.md`](./html.md)'s to state. It runs unconditionally: `renderMarkdownHTML` accepts any `MarkdownNode`, including one a caller constructed by hand, rewrote through `map`, or accepted from elsewhere, so it can never assume its input came from `parseMarkdown` on trusted markdown.

**Raw HTML reaches the page as elements.** Each raw node is read alone, one time, and each element is built from that reading, so a quote or a comment that one node leaves open takes in no text of another. The tags of the source and the Markdown between them become one tree, so `a <kbd>b</kbd>` shows a key, and a task list between `<details>` and `</details>` shows inside it. `collectMarkup` decides which raw nodes take part. Each other raw node shows as escaped text, and so does the node that holds its partner tag:

- a construct with no end, and a start tag or an end tag with no partner among the nodes of the same parent, so `</li>` closes no item and `<b>` absorbs nothing;
- a tag of an element that `sanitize` removes with its content, such as `script`, `style`, `iframe`, `svg`, and every form control but a checkbox;
- a tag of a block element inside a line of text;
- an `li` outside a raw list, a part of a table outside the element that can hold it, and a raw `a` inside or around another link;
- a raw table that holds text, a Markdown block, or another table outside a cell, and a raw `p`, heading, or `ruby` around a Markdown block or around raw HTML that shows as text;
- an element that a browser would close at a tag inside it, such as an `h1` around an `h2`, or a `dt` around a `dt` of another raw node.

A comment, an instruction, a declaration, and a CDATA section of raw HTML write nothing to the page. A cell that a raw table holds without a row is written as it stands, and a browser adds the `tbody` and the `tr` around it.

**The element widening: `input`.** The box of a task item is an `input`, which html's `SAFE_ELEMENTS` omits, so `MARKDOWN_ELEMENTS` adds exactly that element. html keeps an `input` only when its type is `checkbox`, and writes it disabled with no attribute but its type and state. That holds for a checkbox of raw HTML too.

**The attribute widening.** html's `SAFE_ATTRIBUTES` deliberately omits resource `src`, because a sanitized page that keeps its `alt` text and loses its download is the safer default for a general HTML sanitizer. Markdown cannot accept that default — `![alt](src)` is syntax whose entire content is a destination — so `MARKDOWN_ATTRIBUTES` adds `src`. `src` is a member of html's `URL_ATTRIBUTES`, so every widened value still goes through `sanitizeURL`. A refused image keeps its element and its alt text and loses only the destination. The list also adds five attributes that hold a state and no address: `open` of a `details`; `reversed`, `type`, and `value` of an ordered list; and `data-meta`, which holds the rest of a fence's info string. The hard refusals are not part of the allowlist axis at all and cannot be widened by anyone.

```ts
import { parseMarkdown, renderMarkdownHTML } from '@orkestrel/markdown'

const source = [
	'<script>alert(1)</script>',
	'',
	'[link](javascript:alert(1))',
	'',
	'![alt](javascript:alert(1))',
	'',
	'![alt](https://x.dev/pic.png)',
].join('\n')

const html = renderMarkdownHTML(parseMarkdown(source))
// '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p><p><a>link</a></p><p><img alt="alt"></p><p><img src="https://x.dev/pic.png" alt="alt"></p>'
// — the script line is an `html` node and renders as escaped text, so no
// script tag ever reaches the output for html's UNSAFE_ELEMENTS floor to remove; the
// javascript: link keeps its text and drops its href; the javascript: image keeps its
// element and its alt and drops only its src; the https: image keeps its src.
```

**What the composed output looks like.** These differences are worth stating plainly, because they are visible in any byte-level comparison against a hand-rolled markdown renderer:

- **`align`, not `style`.** A table cell declares alignment as `align="left"`, not `style="text-align:left"`. html strips `style` unconditionally before any allowlist check, so a style-carrying cell would arrive at the browser with its alignment silently gone; `align` survives because html narrows it to the closed `TABLE_ALIGNMENTS` set on table cells only.
- **Literal quotes in text.** html's text encoder emits `&`, `<`, and `>` and leaves `"` and `'` alone, which is correct for character data and keeps prose readable: `alert("x" & 'y')` renders as `alert("x" &amp; 'y')`. Attribute values are encoded separately and do get their quotes handled.
- **Compact bytes.** Canonical serialization writes no whitespace between blocks: `# Hi\n\nText.` renders as `<h1>Hi</h1><p>Text.</p>`, not as two newline-separated lines.
- **A refused URL loses the whole attribute.** html removes a URL attribute it refuses rather than emptying it, so an unsafe link renders `<a>x</a>` and an unsafe image `<img alt="x">` — the words survive, the attribute does not appear at all.

**The inbound rule is different, and that asymmetry is deliberate.** Outbound, sanitizing at the very end is right: `markdownToHTML` can stay inert because `renderMarkdownHTML` is the only door to a string and it always sanitizes. Inbound there is no such door. `htmlToMarkdown` produces a `MarkdownDocument`, and the serializer that document eventually reaches — `renderMarkdown` — is not a sanitization boundary and must not become one: it writes markdown source, where a destination is content rather than an executed attribute, and where a value dropped late could not be told apart from a value the author wrote. So the projection bakes html's `sanitizeURL(value, SAFE_URL_SCHEMES)` in at projection time, on every `href` and every `src`, whether or not the AST was ever sanitized — a hand-built one never was. A refused destination empties to `''` and the link or image is kept (`[text]()`), because a bad URL is no reason to lose the words around it. Two pipelines, two last responsible moments; the rule sits at each one rather than in the same place twice.

**Wanting a stricter policy.** Because the composition is exposed rather than hidden, a caller who needs a narrower floor does not need an option on `renderMarkdownHTML`: project with `markdownToHTML`, sanitize with `@orkestrel/html`'s own `HTML` class and whatever `SanitizeOptions` they want, and serialize with html's `renderHTML`. That path can narrow the element set, drop `src` again, or replace the scheme list — and it still cannot drop lower than html's floor, which is the point. The inbound counterpart is [bringing your own element policy](#bringing-your-own-element-policy): the same composition seam placed where that direction's element mapping varies.

## `renderMarkdown` round-trip

`renderMarkdown` is the inverse of `parseMarkdown`: for any `MarkdownDocument` produced by `parseMarkdown`, `parseMarkdown(renderMarkdown(doc))` deep-equals `doc`, and `renderMarkdown` is idempotent — `renderMarkdown(parseMarkdown(renderMarkdown(doc))) === renderMarkdown(doc)` — except for emphasis beside other emphasis inside a third one, struck text beside other struck text, an emphasis two levels inside another whose opening marker stands between two punctuation characters and so can also close, a `U+FEFF` character beside an emphasis marker, and a level 2 heading whose last line holds a pipe inside a code span or a raw tag and reads as a one-column table header. It writes every node to one canonical markdown form, never the source's original (possibly variant) spelling:

| Construct          | Canonical form                                                                                                                                                                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Emphasis           | One marker family per nesting parity: `*em*` / `**strong**` at even emphasis depth, `_em_` / `__strong__` at odd. An emphasis right after another one takes the other family. A letter beside a marker is a character reference where the marker would not pair otherwise. See the following paragraph. |
| Struck text        | `~~struck~~`, or `~struck~` inside an odd number of other strikes. A letter beside it is a character reference where the marker faces punctuation.                                                                                                                                                      |
| Bulleted list item | `- `, or `* ` for a list that follows another bulleted list or opens an item of a `- ` list, or `+ ` for a tight list whose hyphens would read as a table. Three spaces open each line of a list before an indented block.                                                                              |
| Ordered list item  | `N. ` — sequential ordinals from the list's `start` to at most `999999999`, or `N) ` for a list that follows another ordered list.                                                                                                                                                                      |
| Task item          | `[ ] ` or `[x] ` after the marker of the list. An item whose first block is no paragraph with content gets none.                                                                                                                                                                                        |
| Thematic break     | `---`, or `___` as the first child of a list item and after another block of a tight item, regardless of source marker.                                                                                                                                                                                 |
| Fenced code block  | Backtick fences, widened past any 3+ backtick run already inside the body.                                                                                                                                                                                                                              |
| Blockquote         | `> `-prefixed lines (`>` alone for an otherwise-empty line).                                                                                                                                                                                                                                            |
| GFM table          | 1-space-padded cells, `\|`-escaped literal pipes, an explicit alignment delimiter row (bare `---` for a `null` column).                                                                                                                                                                                 |
| Link               | `[text](href "title")` — `href` in angle brackets when it holds white space or a control character or opens with `<`. A bare address takes the same form.                                                                                                                                               |
| Definition         | `[label]: href "title"`, with the label as written and four spaces before each later line of it.                                                                                                                                                                                                        |
| Image              | `![alt](src)` — `src` escaped exactly like a link `href`, alt written from the image's inline children.                                                                                                                                                                                                 |
| Raw HTML           | The value as written; four spaces open a paragraph line that would start a block.                                                                                                                                                                                                                       |
| Hard break         | Exactly two spaces then a newline, and only where a line can end (see [Images and hard breaks](#images-and-hard-breaks)).                                                                                                                                                                               |
| Block separation   | Exactly one blank line between top-level blocks, and between the items and the blocks of a loose list; none in a tight list. A document with zero blocks renders `''`.                                                                                                                                  |

Sanitization is not a markdown-writing concern and does not appear in that table. A destination that needed judging was judged earlier — by html's floor on the way out to HTML, or by `htmlToMarkdown` on the way in — so `renderMarkdown` writes what the AST holds and escapes only what re-parsing requires.

**Why emphasis alternates.** A single canonical marker would be canonical and wrong: `**b *c***` closes ambiguously, because three identical markers in a row have more than one reading. Alternating families by nesting parity removes the ambiguity structurally — a nested run never shares a delimiter with the run enclosing it, so `**b _c_**` and `*x _a **c** b_ y*` each have exactly one parse. The form is still canonical in the sense that matters: it is a function of the AST alone — the emphasis depth, and whether another emphasis stands right before — never of the source's original spelling, so `_a **c** b_` and `*a __c__ b*` both write as `*a __c__ b*` and re-parse to the same tree.

A `text` node's literal content is backslash-escaped wherever it would otherwise re-parse as different markup (a leading `#`, a leading list marker, a leading `---` run, a literal `*`/`_`/`~`/`` ` ``/`[`/`]`/`<`/`&`, a trailing `!` before a link, text outside a link that reads as a bare address); a heading whose inline text ends in a `#` run (with or without leading whitespace) has that run's first `#` backslash-escaped so it cannot be mistaken for an ATX closing sequence on reparse — the round-trip soundness a parser owes its inverse, so parsing the rendered source returns the document it was rendered from.

This invariant is scoped to documents `parseMarkdown` produced (or an equivalent well-formed `MarkdownDocument`). A value fabricated through `map` (or constructed by hand) that stuffs block-significant content or an embedded newline into a node field `renderMarkdown` treats as literal text (a `TextRun.value`, a `LinkNode.href`, …) has no round-trip promise — `renderMarkdown` still never throws, but the resulting source might not reparse back to the same AST.

## `htmlToMarkdown` projection

`htmlToMarkdown` is the inbound direction: an `@orkestrel/html` `HTMLNode` in, a `MarkdownDocument` out, structurally identical to one `parseMarkdown` produces. It lives here rather than in html for the same reason `markdownToHTML` does — deciding that a `<pre>` is a fenced code block, that a `<div>` is nothing at all, and that a `<td>` holding two paragraphs must become one line of text is markdown-format knowledge, and html has no business carrying it.

**The engine is borrowed, the projection is not.** The traversal is html's own `foldNode` catamorphism, driven by a total handler table: `projectHTMLNode` for the containers (`document`, `element`) and `projectHTMLLeaf` for the leaves (`text`, `comment`, `doctype`). That is a deliberate reuse rather than a rebuild: html's fold already owns bottom-up ordering, cycle termination, and depth capping over its own AST, and reimplementing them here would mean maintaining a second, subtly different traversal of somebody else's data structure. What this package contributes is the fold value and the element mapping.

**The fold value is `MarkdownProjection`.** A node cannot know what it will become, because markdown decides late: a `<td>`'s content is inline inside a table and a paragraph outside one, and a `<code>` body is a code span in prose and a verbatim block under a `<pre>`. Rather than guess, every node reports each view an ancestor could want, and the ancestor that knows the context takes the one it needs:

| Field     | What it carries                                                     | Who consumes it                                  |
| --------- | ------------------------------------------------------------------- | ------------------------------------------------ |
| `blocks`  | block content, with surrounding inline runs already made paragraphs | a document, a `blockquote`, an `li`              |
| `inlines` | inline content; empty whenever `blocks` is not                      | a link, an emphasis, a table cell                |
| `text`    | raw subtree text — whitespace uncollapsed, escapes unresolved       | a `code` span, a `pre > code` body               |
| `cells`   | the cells this node gives an enclosing row                          | a `tr`                                           |
| `rows`    | the rows this node gives an enclosing table                         | a `table`, through the `thead` / `tbody` between |
| `spaced`  | `true` when a paragraph of `blocks` stands in a `p`                 | a `ul` or an `ol`, which it makes loose          |

`blocks` and `inlines` are exclusive by construction — `mergeProjections` wraps a pending inline run into a paragraph the moment any sibling contributes a block, at that exact source position — so interleaving is never lost and no ancestor has to decide the same question twice. `projectionToBlocks` and `projectionToInlines` are the two readers, and `createProjection` is the one constructor that enforces the exclusivity invariant.

**The element mapping** is `projectHTMLNode`, and it is the only place that decides what an HTML tag becomes:

| HTML                                                                                                                   | Markdown                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `h1`–`h6`                                                                                                              | a heading at that level; levels 1 and 2 keep their line feeds and hard breaks                                                                                                                                                                                     |
| `p`, `li`                                                                                                              | their block content, with a bare inline run wrapped in a paragraph                                                                                                                                                                                                |
| `blockquote`                                                                                                           | a blockquote over that same block view                                                                                                                                                                                                                            |
| `hr`, `br`                                                                                                             | a thematic break, a hard break; a `br` where no line can end, or after another `br`, is a raw `<br>`                                                                                                                                                              |
| `del` / `s` / `strike`                                                                                                 | struck text, with its padding outside the markers; one directly inside another adds no node, two side by side are one, and one around a block leaves the block alone                                                                                              |
| `strong` / `b`, `em` / `i`                                                                                             | strong and ordinary emphasis; whitespace padding moves outside the markers, because markdown refuses `* x *`                                                                                                                                                      |
| `code`                                                                                                                 | a code span, from the raw subtree text with each white space run that holds a line feed collapsed to one space; two side by side are one                                                                                                                          |
| `pre`                                                                                                                  | a code block: verbatim through a first `code` element child (its `language-` class naming the language, its `data-meta` the rest of the info string), else `renderText`; a `code` with a `data-meta` and no language stays raw HTML                               |
| `a`, `img`                                                                                                             | a link and an image, each destination re-sanitized and each `title` kept; an `a` around another `a` gives its content alone; an `img`'s `alt` becomes one text child, and an `img` with a `width` or a `height` is a raw tag                                      |
| `ul` / `ol`                                                                                                            | a list, ordered from the tag and numbered from `start`; one item per `li`, so an empty `li` is still an item; an `li` that a checkbox opens is a task item; loose when a paragraph of an item stands in a `p`                                                     |
| `ol` with `reversed`, a letter or Roman `type`, a `start` below 0 or past 9 digits, or an `li` with a `value`          | raw tags for the list and for each `li`, with Markdown between them                                                                                                                                                                                               |
| `abbr`, `bdo`, `cite`, `dfn`, `ins`, `kbd`, `mark`, `q`, `rp`, `rt`, `ruby`, `samp`, `small`, `sub`, `sup`, `u`, `var` | raw tags around their inline content; raw blocks around block content; a `rt`, `rp`, or `ruby` that no page can hold around its content gives the content alone                                                                                                   |
| `details`, `summary`, `dl`, `dt`, `dd`, `figure`, `figcaption`                                                         | raw blocks, with Markdown between them; a `summary`, `dt`, `dd`, or `figcaption` of inline content is one raw block; a `dt` or `dd` around another one gives its content alone; in a tight list the blocks of an item from the first raw one on are one raw block |
| `th` / `td`, `tr`, `table`                                                                                             | a cell (alignment from its `text-align` style or its `align`), a row, and a GFM table whose header is the first `th`-bearing row                                                                                                                                  |
| any `UNSAFE_ELEMENTS` element                                                                                          | nothing at all, text included, except a checkbox that opens no item, which is a raw `input`                                                                                                                                                                       |
| anything else                                                                                                          | unwraps to its children                                                                                                                                                                                                                                           |

The `pre`, list, and table rows read their own node rather than only their children's projections, because HTML puts the fact in a position rather than in a value: a `pre` takes its body from its `code` child's raw text, a list takes one item per `li` child, and a `tr` accepts only its own direct cells while a `table` derives the header row from its own source structure.

**The anchor law.** HTML is richer than markdown, so the bytes of every page cannot round-trip and the input document is the wrong fixpoint to promise. The right one is the projected AST:

```text
parseMarkdown(renderMarkdown(htmlToMarkdown(x))) deep-equals htmlToMarkdown(x)
```

Whatever the projection emits, markdown can write it and re-read it as the same tree. That is why the projection normalizes rather than translates literally — whitespace collapsed, edges trimmed, a blank paragraph dropped, a hard break kept only where a line can end, an emphasis's padding moved outside its markers: a shape markdown cannot write back is a shape this projection has no business producing. The law is proved over a corpus with one entry per construct the projection can emit, and again over the whole corpus concatenated into one document.

**The law of a trip.** A tree that `htmlToMarkdown` gives comes back equal from the page that `renderMarkdownHTML` writes for it:

```text
htmlToMarkdown(parseDocument(renderMarkdownHTML(tree))) deep-equals tree
```

It holds for a tree of `parseMarkdown` too, unless the source holds one of the shapes in the following list. Such a tree changes on its first trip, and never again.

- A link definition gives its address to each link, and reaches no page.
- An address that `sanitizeURL` refuses, formatting in the alternative text of an image, and a comment, an instruction, or a declaration do not reach the page. A space in an address becomes `%20`.
- Raw HTML in another spelling than `renderStartTag` writes, raw HTML that Markdown has syntax for, such as `<b>`, and a raw wrapper such as `<div>` read back as the preceding table states.
- A raw tag that shows as text reads back as that text.
- White space from a character reference collapses as HTML reads it. A loose list that holds no paragraph, or one item of one block, reads back as tight.
- A checkbox beside the paragraph of its item reads back inside that paragraph, as `renderMarkdownHTML` writes a task: `<li><input type="checkbox"><p>a</p></li>` returns as the item `[ ] a`.
- A list reads back as loose when one item holds two blocks that read apart only with a blank line between them, such as two paragraphs, two quotes, or a `<kbd>` around a paragraph. The words of its other items gain a `p`.
- A line feed after a leading raw tag stays a line feed, and becomes a space in a cell and in a heading of level 3 to 6.

The matrix `tests/fixtures/matrices/parity.md` states what each construct keeps in each direction, and in each place it can stand.

```ts
import {
	htmlToMarkdown,
	parseMarkdown,
	renderMarkdown,
	renderMarkdownHTML,
} from '@orkestrel/markdown'
import { parseDocument } from '@orkestrel/html'

const page = '<details open><summary>Dock <kbd>4</kbd></summary><p>Weigh</p></details>'
const source = renderMarkdown(htmlToMarkdown(parseDocument(page)))
// '<details open>\n\n<summary>Dock <kbd>4</kbd></summary>\n\nWeigh\n\n</details>'
renderMarkdownHTML(parseMarkdown(source)) === page // true
```

**What it loses, honestly.** The projection is lossy by construction, and these are the losses worth knowing before you rely on it:

- **Comments and doctypes vanish.** Neither carries anything markdown can represent, so both project to nothing.
- **Unknown wrappers unwrap.** An element with no markdown meaning that `HTML_CARRIED_NAMES` does not list contributes its children and disappears, so `<section><div>text</div><p>para</p></section>` keeps two blocks and loses two tags. Wrapper soup melts; content keeps its shape, and two block elements side by side stay two paragraphs.
- **`UNSAFE_ELEMENTS` subtrees contribute nothing at all — text included.** A `<script>` body is not prose that lost its tag; it is content that never existed. Dropping the subtree whole is what stops it resurfacing.
- **Block content in a table cell flattens.** Markdown has no way to put a paragraph inside a cell, so a cell's paragraphs become one line of their inline content, and any other block becomes a text node of its words: a `<td>` holding `<p>a</p><p>b</p>` becomes the cell `a b`.
- **A table takes one shape.** A `caption` becomes a paragraph before the table, a spanned cell follows the grid rule, a row header is an ordinary cell, and a table without a head uses its first row. A table in the shape that `renderMarkdownHTML` writes keeps every row and column, blank ones too.
- **Presentation generally.** Attributes outside the small set the mapping reads (`href`, `src`, `alt`, `title`, `class` for a code language, `data-meta`, `align` and `text-align` on a cell, `start` on an `ol`) have no markdown home and are not preserved. A raw tag keeps the attributes of `MARKDOWN_ATTRIBUTES`, and no `id`.
- **Form state.** A checkbox is the one form control that survives.

Depth is the one bound markdown does not set here; see the inherited cap in [Depth degrade semantics](#depth-degrade-semantics).

### Bringing your own element policy

`projectHTMLNode` and `projectHTMLLeaf` are exported as handlers, not hidden inside `htmlToMarkdown`, precisely so that the element mapping is replaceable without forking the projection. The vocabulary a replacement needs is exported alongside them: `createProjection` builds one with the exclusivity invariant enforced, `mergeProjections` combines a node's children into it, `projectionToBlocks` and `projectionToInlines` read one back out, and `trimInlines` and `normalizeInlines` reduce an inline run to a shape markdown can actually write. So a caller with a house rule — an element markdown has no opinion about, a wrapper that belongs in a blockquote, a `<kbd>` that reads better as code than as raw HTML — writes one handler, delegates everything else to the default, and folds with html's `foldNode` exactly as `htmlToMarkdown` does:

The outbound counterpart is the stricter-policy recipe in [Sanitization policy](#sanitization-policy): the same composition seam placed where that direction's sanitize floor varies.

```ts
import type { ElementNode, HTMLDocument, HTMLNode } from '@orkestrel/html'
import type { MarkdownDocument, MarkdownProjection } from '@orkestrel/markdown'
import { foldNode, parseDocument as parseHTML } from '@orkestrel/html'
import {
	createProjection,
	mergeProjections,
	projectHTMLLeaf,
	projectHTMLNode as projectDefaultHTMLNode,
	projectionToBlocks,
	renderMarkdown,
} from '@orkestrel/markdown'

// House rule: <kbd>Esc</kbd> reads as a code span. Every other element keeps the default.
function projectHTMLNode(
	node: ElementNode | HTMLDocument,
	children: readonly MarkdownProjection[],
): MarkdownProjection {
	if (node.category === 'element' && node.name === 'kbd') {
		const merged = mergeProjections(children)
		return createProjection({
			inlines: [{ element: 'code', value: merged.text }],
			text: merged.text,
		})
	}
	return projectDefaultHTMLNode(node, children)
}

function project(node: HTMLNode): MarkdownDocument {
	return {
		element: 'document',
		children: projectionToBlocks(
			foldNode<MarkdownProjection>(node, {
				document: projectHTMLNode,
				element: projectHTMLNode,
				text: projectHTMLLeaf,
				comment: projectHTMLLeaf,
				doctype: projectHTMLLeaf,
			}),
		),
	}
}

renderMarkdown(project(parseHTML('<p>Press <kbd>Esc</kbd> twice.</p>'))) // 'Press `Esc` twice.'
```

The custom policy inherits everything the default has: the same fold, the same depth bound, the same totality, and the same anchor law for every element it did not override.

## Relationship with `@orkestrel/contract`

Markdown's validation surface is a thin, purpose-built layer over `@orkestrel/contract`'s guard/combinator/shape machinery:

- **From-unknown guards for untrusted ASTs.** `isInlineNode` / `isBlockNode` / `isMarkdownNode` / `isMarkdownDocument` (`validators.ts`) are `Guard<T>` values composed from `recordOf` / `arrayOf` / `unionOf` / `literalOf` / `lazyOf` — each is total (never throws, even on cyclic or excessively deep input) because every combinator involved is throw-contained by `@orkestrel/contract`'s guard contract. These validate a value that did **not** necessarily come from `parseMarkdown` — a deserialized document, a value crossing a process/RPC boundary.
- **Leaf shapes + compiled contracts, in lockstep.** `shapers.ts` declares `ContractShape` values (`textRunShape`, `codeSpanShape`, `htmlTagShape`, `htmlBlockShape`, `lineBreakShape`, `codeBlockShape`, `thematicBreakShape`, `tableAlignShape`, `listItemMatchShape`) for the AST's non-recursive node types except `DefinitionNode`, which is guard-only. `factories.ts` compiles the node shapes among them, apart from `htmlTagShape` and `htmlBlockShape`, through `createContract` into `ContractInterface<T>` bundles — `schema` / `is` / `parse` / `generate` derived from one declaration, so they can never drift from each other.
- **Why recursive nodes are guard-only.** A `ContractShape` tree has no lazy/self-referential node — it is a finite, developer-authored tree the compilers can walk exhaustively. Any AST type whose fields recurse into `BlockNode` / `InlineNode` / `MarkdownNode` (`EmphasisNode`, `StrikeNode`, `LinkNode`, `ImageNode`, `HeadingNode`, `ParagraphNode`, `ListItemNode`, `ListNode`, `TableNode`, `BlockquoteNode`, `MarkdownDocument`) is therefore **not** shaped — it stays guard-only, expressed directly in `validators.ts` with `@orkestrel/contract`'s `lazyOf` (the sanctioned recursion entry point: the thunk defers construction so a self-referential guard never references itself before it exists).

## Patterns

Each of the following features has a compact, runnable example. Together they cover every `MarkdownInterface`
method, every standalone projection and traversal helper, and the contract-factory fixture path.

### Construct from a string and narrow with a guard

Construct a `Markdown` from a source string and narrow a found node with a guard:

```ts
import { Markdown, isHeadingNode } from '@orkestrel/markdown'

const markdown = new Markdown('# Title\n\nA **bold** [link](https://x.dev).')
markdown.document.children[0] // { element: 'heading', level: 1, children: [...] }

const heading = markdown.find(isHeadingNode) // HeadingNode | undefined, narrowed
if (heading !== undefined) heading.level // number — narrowed to HeadingNode
```

### Construct from an adopted document

Adopt an already-parsed `MarkdownDocument` after validating it with a guard:

```ts
import { Markdown, isMarkdownDocument } from '@orkestrel/markdown'
import type { MarkdownDocument } from '@orkestrel/markdown'

function adopt(candidate: unknown): Markdown | undefined {
	if (!isMarkdownDocument(candidate)) return undefined // total guard - never throws
	return new Markdown(candidate) // adopted as-is, not re-validated
}

const good: MarkdownDocument = { element: 'document', children: [] }
adopt(good) // Markdown instance
adopt({ element: 'bogus' }) // undefined - rejected before Markdown ever adopts it
```

### Filter and flatten

Filter every link node and flatten each one down to its link text:

```ts
import { Markdown, isLinkNode, flattenText } from '@orkestrel/markdown'

const markdown = new Markdown('See [one](https://a.dev) and [two](https://b.dev).')
const links = markdown.filter(isLinkNode) // readonly LinkNode[]
const labels = links.map((link) => flattenText(link)) // ['one', 'two']
```

### Chain `map` rewrites, then write back with `renderMarkdown`

Chain two `map` rewrites and write the result back out with `renderMarkdown`:

```ts
import { Markdown, renderMarkdown } from '@orkestrel/markdown'

const markdown = new Markdown('See [one](https://a.dev) and [two](https://b.dev).')

const shouted = markdown.map((node) =>
	node.element === 'text' ? { element: 'text', value: node.value.toUpperCase() } : node,
)
const linked = shouted.map((node) =>
	node.element === 'link' ? { ...node, href: `${node.href}?ref=guide` } : node,
)

renderMarkdown(linked.document) // 'SEE [ONE](https://a.dev?ref=guide) AND [TWO](https://b.dev?ref=guide).'
```

Each `map` call returns a new `MarkdownInterface` — the original `markdown` is never mutated, so a
transform pipeline is a chain of small, composable, side-effect-free rewrites ending in a projection.

### Reduce into an accumulator

Reduce over every heading node into a plain array of heading levels:

```ts
import { Markdown, isHeadingNode } from '@orkestrel/markdown'

const markdown = new Markdown('# One\n\n## Two\n\nBody text.')

const levels = markdown.reduce<readonly number[]>(
	(accumulator, node) => (isHeadingNode(node) ? [...accumulator, node.level] : accumulator),
	[],
) // [1, 2]
```

### Environment-agnostic fold

Fold a document through a total `MarkdownHandlerMap` that projects it to a plain HTML string:

```ts
import { Markdown } from '@orkestrel/markdown'
import type { MarkdownHandlerMap } from '@orkestrel/markdown'

// A fold is total: one handler per element, no default arm, so a new AST node is a
// compile error here rather than a silent omission at runtime. Reach for `renderMarkdownHTML`
// for real HTML — this table is the shape of an arbitrary projection, not a renderer.
const toHTML: MarkdownHandlerMap<string> = {
	document: (_, children) => children.join('\n'),
	heading: (node, children) => `<h${node.level}>${children.join('')}</h${node.level}>`,
	paragraph: (_, children) => `<p>${children.join('')}</p>`,
	rule: () => '<hr>',
	blockquote: (_, children) => `<blockquote>${children.join('\n')}</blockquote>`,
	fence: (node) => `<pre><code>${node.code}</code></pre>`,
	list: (node, children) =>
		node.ordered ? `<ol>${children.join('')}</ol>` : `<ul>${children.join('')}</ul>`,
	entry: (_, children) => `<li>${children.join('')}</li>`,
	table: (_, children) => `<table>${children.join('')}</table>`,
	definition: () => '',
	html: () => '',
	tag: () => '',
	text: (node) => node.value,
	emphasis: (node, children) =>
		node.strong ? `<strong>${children.join('')}</strong>` : `<em>${children.join('')}</em>`,
	strike: (_, children) => `<del>${children.join('')}</del>`,
	code: (node) => `<code>${node.value}</code>`,
	break: () => '<br>',
	link: (node, children) => `<a href="${node.href}">${children.join('')}</a>`,
	image: (node, children) => `<img src="${node.src}" alt="${children.join('')}">`,
}

const markdown = new Markdown('# Hi')
markdown.fold(toHTML) // '<h1>Hi</h1>'
```

### Shallow streaming with `stream()`

`stream()` returns a web-standard `ReadableStream<BlockNode>` — a fresh, pull-based stream every
call (one block enqueued per `pull`, so a slow reader's backpressure is respected). Each of these
ways consumes it:

```ts
import { Markdown } from '@orkestrel/markdown'

const markdown = new Markdown('# Title\n\nFirst.\n\nSecond.')

// universal — a reader loop works in every ReadableStream-supporting environment
const reader = markdown.stream().getReader()
const tops: string[] = []
for (;;) {
	const result = await reader.read()
	if (result.done) break
	tops.push(result.value.element) // shallow — top-level blocks only
}
// tops: ['heading', 'paragraph', 'paragraph']

// Node / Deno / Firefox support native async iteration of ReadableStream
const topsAsync: string[] = []
for await (const block of markdown.stream()) topsAsync.push(block.element)
```

### Sync deep iteration

Walk every node synchronously with the deep, depth-first `walk` generator:

```ts
import { Markdown } from '@orkestrel/markdown'

const markdown = new Markdown('# Title\n\nA **bold** word.')

const all: string[] = []
for (const node of markdown.walk()) all.push(node.element) // deep, depth-first, pre-order
```

### Async iteration with `for await…of`

Consume `walk()` and `stream()` alike with `for await…of`, in a writer that only needs an async iterable:

```ts
import { Markdown } from '@orkestrel/markdown'

const markdown = new Markdown('# Title\n\nA **bold** word.')

async function writeAll(writer: { write(chunk: string): void }): Promise<void> {
	for await (const node of markdown.walk()) writer.write(node.element) // sync generator, for-await composes fine
}

// `for await…of` also works over `stream()` — `ReadableStream` is natively async-iterable in
// Node / Deno / Firefox. Environments without that support use the preceding reader loop instead.
async function streamAll(writer: { write(chunk: string): void }): Promise<void> {
	for await (const block of markdown.stream()) writer.write(block.element)
}
```

`walk()` is a single lazy, sync generator over every node (deep, depth-first, pre-order,
root-inclusive) — a `for await…of` over it composes naturally with any async pipeline (a stream
writer, a queue) without first collecting the whole traversal into memory or needing a separate
async iterator.

### Standalone projections and traversal on a bare node

Run the class-free projections, traversal, and rewrite functions directly against a bare node or document:

````ts
import { parseDocument as parseHTML } from '@orkestrel/html'
import {
	Markdown,
	markdownToHTML,
	renderMarkdownHTML,
	renderMarkdown,
	htmlToMarkdown,
	walkMarkdownNodes,
	foldMarkdownTree,
	rewriteMarkdownDocument,
	parseInline,
	parseMarkdown,
	parseFence,
} from '@orkestrel/markdown'
import type { MarkdownHandlerMap } from '@orkestrel/markdown'

const markdown = new Markdown('# Hi\n\nText.')

renderMarkdownHTML(markdown.document) // '<h1>Hi</h1><p>Text.</p>' — sanitized, canonical, compact

// The intermediate AST, for a caller who wants to apply their own HTML policy.
markdownToHTML(markdown.document) // { category: 'document', children: [...] }

// renderMarkdown round-trip: parseMarkdown(renderMarkdown(doc)) deep-equals doc.
const roundTripped = parseMarkdown(renderMarkdown(markdown.document))

// The inbound direction: HTML in, the same MarkdownDocument shape a parse produces.
const imported = htmlToMarkdown(parseHTML('<h1>Release notes</h1><p>Ship <b>fast</b>.</p>'))
renderMarkdown(imported) // '# Release notes\n\nShip **fast**.'

// The class-free path: walkMarkdownNodes / foldMarkdownTree / rewriteMarkdownDocument all operate on a bare MarkdownNode,
// no Markdown instance required.
const heading = markdown.document.children[0]
const elements = [...walkMarkdownNodes(heading)].map((node) => node.element) // ['heading', 'text']

const countHandlers: MarkdownHandlerMap<number> = {
	document: (_, children) => children.reduce((a, b) => a + b, 0),
	heading: (_, children) => 1 + children.reduce((a, b) => a + b, 0),
	paragraph: (_, children) => 1 + children.reduce((a, b) => a + b, 0),
	rule: () => 1,
	blockquote: (_, children) => 1 + children.reduce((a, b) => a + b, 0),
	fence: () => 1,
	list: (_, children) => 1 + children.reduce((a, b) => a + b, 0),
	entry: (_, children) => 1 + children.reduce((a, b) => a + b, 0),
	table: (_, children) => 1 + children.reduce((a, b) => a + b, 0),
	definition: () => 1,
	html: () => 1,
	tag: () => 1,
	text: () => 1,
	emphasis: (_, children) => 1 + children.reduce((a, b) => a + b, 0),
	strike: (_, children) => 1 + children.reduce((a, b) => a + b, 0),
	code: () => 1,
	break: () => 1,
	link: (_, children) => 1 + children.reduce((a, b) => a + b, 0),
	image: (_, children) => 1 + children.reduce((a, b) => a + b, 0),
}
const nodeCount = foldMarkdownTree(heading, countHandlers) // 2

// rewriteMarkdownDocument is copy-on-write and returns a MarkdownDerivation: the rewritten value, plus
// the input node each rewritten node was produced from. An unchanged subtree keeps its
// identity, so an identity rewrite returns the very same document object and records no
// derivation at all.
const [rewritten, derivations] = rewriteMarkdownDocument(markdown.document, (node) =>
	node.element === 'text' ? { element: 'text', value: node.value.toLowerCase() } : node,
)
rewritten.children.length === markdown.document.children.length // true — same shape, lowercased text
derivations.size > 0 // true — the rebuilt spine, keyed by the output nodes

const [unchanged] = rewriteMarkdownDocument(markdown.document, (node) => node)
unchanged === markdown.document // true — nothing changed, so nothing was rebuilt

const fragment = parseInline('a **bold** span') // readonly InlineNode[], no block structure
const fence = parseFence('```ts\nconst x = 1\n```') // { language: 'ts', text: 'const x = 1' }
````

### Scan one inline construct

The inline phase's construct scanners are exported leaves, so a caller can run one against a bare
string window without a document around it. Each returns its parsed node and the index its syntax
ended at, or `undefined` when the shape does not hold — the point at which the engine degrades the
opening marker to literal text.

```ts
import { scanEmphasis, scanInline, scanLink } from '@orkestrel/markdown'

scanInline('a **b** c', 0, 9) // readonly InlineNode[] — text, emphasis, text

const link = scanLink('[docs](https://x.dev)', 0, 21)
link?.node.href // 'https://x.dev'
link?.end // 21

const emphasis = scanEmphasis('**bold**', 0, 8)
emphasis?.node.strong // true
emphasis?.end // 8

scanLink('[unclosed', 0, 9) // undefined — degrades to a literal `[`
```

`locateLink` and `locateEmphasis` are the same scans without the node construction: they return the
syntax bounds, and `locateLink` also returns the `href` and `title`.

`scanLink` and `scanEmphasis` are standalone leaves rather than steps of the engine. A parse runs
`scanInlineSource`, which locates the constructs with `collectInlineBounds` / `collectEmphasisBounds`, recurses into
itself for the construct's children, and passes that child run through `coalesceText` before storing
it. `scanLink` and `scanEmphasis` skip that step: `node.children` is the raw scan output, which
is not coalesced. Apply `coalesceText` yourself when you depend on coalescing.

### Guide-parity extraction

Extract every `## Surface`-table identifier from this guide's own markdown text:

```ts
import { Markdown, isTableNode, flattenText } from '@orkestrel/markdown'

// Extract every Surface-table first-column identifier from this very guide.
function extractSurfaceNames(source: string): readonly string[] {
	const markdown = new Markdown(source)
	const tables = markdown.filter(isTableNode) // readonly TableNode[] — narrowed, no cast needed
	return tables.flatMap((table) =>
		table.rows.map((row) => flattenText({ element: 'paragraph', children: row[0] ?? [] })),
	)
}
```

### Contract-backed fixture generation

Compile a shape into a contract and generate a reproducible fixture from a seed:

```ts
import { createTextContract } from '@orkestrel/markdown'
import { seededRandom } from '@orkestrel/contract'

const text = createTextContract()
text.schema // the compiled JSON Schema for TextRun
const fixture = text.generate(seededRandom(42)) // reproducible seed data
text.is(fixture) // true — guard / generator stay in lockstep
```

## Tests

- [`tests/guides.test.ts`](../tests/guides.test.ts) — the `## Surface` ↔ `src/core` bijection (value + type exports), the `MarkdownInterface` ↔ `Markdown` method bijection, and the equality gate: every `Summary` cell against its declaration's description paragraph, the titled `Construct from a string and narrow with a guard` fence against the `@example` block of that title (pinned so the titled pair cannot be retired silently), and the README pitch against this guide's tagline. It also runs the flagship fences and asserts the values their comments claim.
- [`tests/src/core/Markdown.test.ts`](../tests/src/core/Markdown.test.ts) — `walk` / `find` / `filter` / `map` / `reduce` / `fold` / `stream` behavior, construction from a string vs. an already-parsed document.
- [`tests/src/core/MarkdownLineIterator.test.ts`](../tests/src/core/MarkdownLineIterator.test.ts) — lookahead cursor stepping across block boundaries, non-closing borrowed-cursor behavior across `break` and `.take(1)`, normalized exhausted `next()` steps, and prototype member pinning.
- [`tests/src/core/parsers.test.ts`](../tests/src/core/parsers.test.ts) — `parseMarkdown` / `parseInline` / `parseBlocks`, incl. degrade semantics at `MAX_DEPTH`.
- [`tests/src/core/validators.test.ts`](../tests/src/core/validators.test.ts) — structural predicates + per-node guards + the from-unknown AST guards (soundness on cyclic / untrusted input).
- [`tests/src/core/helpers.test.ts`](../tests/src/core/helpers.test.ts) — the pure line/block/inline scanning leaves, including the `collectTable` / `collectList` construct scanners; `markdownToHTML` (the unsanitized projection) and `renderMarkdown` (canonical forms, the emphasis-parity corpus, the parse↔render round-trip); the projection leaves (`trimInlines` / `normalizeInlines` / `mergeProjections` / `projectionToBlocks` / `projectionToInlines` / `projectHTMLLeaf` / `projectHTMLNode`) and `htmlToMarkdown` end to end — element mapping, untrusted and cyclic input, the round-trip anchor law over the projection corpus, and the grand markdown → HTML → markdown trip; plus `walkMarkdownNodes` / `foldMarkdownTree` / `rewriteMarkdownDocument` / `flattenText`.
- [`tests/src/core/compilers.test.ts`](../tests/src/core/compilers.test.ts) — `renderMarkdownHTML` as the composed pipeline: structure, escaping and sanitization, the `@orkestrel/html` URL floor, the `src` widening, raw HTML as elements and as text, the law of a trip over every pair of the parity fixtures, composed elements, and the `MAX_DEPTH` degrade arms.
- [`tests/src/core/shapers.test.ts`](../tests/src/core/shapers.test.ts) — per-shape guard exactness, JSON Schema essentials, seeded generate round-trips, parse rebuilds, and bidirectional `Infer` ↔ interface type parity.
- [`tests/src/core/factories.test.ts`](../tests/src/core/factories.test.ts) — `createMarkdown` + the compiled node contracts (`is` / `parse` / `schema` / `generate` round-trips).

## See also

- [`AGENTS.md`](../AGENTS.md) — the repository rules, including the documentation contract every guide here is held to.
- [`README.md`](README.md) — the guides index.

## Node and scan operations

These operations also accept the child results and recorders supplied by their callers. The handler example uses `countHandlers` from the preceding traversal example.

### `projectMarkdownNode`

```ts
projectMarkdownNode({ element: 'text', value: 'hi' }, []) // { category: 'text', value: 'hi' }
```

### `renderMarkdownNode`

```ts
renderMarkdownNode({ element: 'rule' }, [], '', 0) // '---'
```

### `foldMarkdownNode`

```ts
foldMarkdownNode({ element: 'text', value: 'hi' }, countHandlers, []) // 1
```

### `rebuildMarkdownNode`

```ts
const original: ParagraphNode = { element: 'paragraph', children: [] }
rebuildMarkdownNode(original, []) === original // true
```

### `rebuildMarkdownCell`

```ts
rebuildMarkdownCell([], [].values(), []) // []
```

### `acceptMarkdownNode`

```ts
const original: TextRun = { element: 'text', value: 'hi' }
acceptMarkdownNode(original, original, { element: 'rule' }) === original // true
```

### `walkMarkdownCharacters`

```ts
Array.from(walkMarkdownCharacters('ab', 0, 2)) // [[0, 'a'], [1, 'b']]
```

### `countMarkdownRun`

```ts
countMarkdownRun('***x', 0, 4) // 3
```

### `findFollowingNode`

```ts
findFollowingNode([], 0) // undefined
```

### `escapeFenceText`

```ts
escapeFenceText('a&b') // 'a\\&b'
```

### `escapeMarkdownText`

```ts
escapeMarkdownText('*hi*', false) // '\\*hi\\*'
escapeMarkdownText('see www.x.dev', false) // 'see www\\.x.dev'
```

### `recordMarkdownText`

```ts
const nodes: InlineNode[] = []
recordMarkdownText({ text: 'a', segments: [] }, 'a', 0, 1, new Map(), nodes)
nodes // [{ element: 'text', value: 'a' }]
```

### `scanMarkdownInline`

```ts
scanMarkdownInline({ text: '`x`', segments: [] }, 0, 3, new Map(), 0)?.end // 3
```

### `walkMarkdownLines`

```ts
Array.from(walkMarkdownLines(splitLines('a\nb'), 1)) // [1]
```

### `splitTextRuns`

```ts
splitTextRuns([{ element: 'text', value: 'a' }]).length // 1
```

### `listChildren`

```ts
listChildren({ element: 'document', children: [] }) // []
```

### `trimLeading`

```ts
trimLeading([{ element: 'text', value: ' a ' }]) // [{ element: 'text', value: 'a ' }]
```

### `trimTrailing`

```ts
trimTrailing([{ element: 'text', value: ' a ' }]) // [{ element: 'text', value: ' a' }]
```

## Layout and delimiter operations

### `parseLayout`

```ts
parseLayout('# Spec\n\nTarget: 42').children[0]?.structure // 'section'
```

### `parseLayoutProvenance`

```ts
const [doc, spans] = parseLayoutProvenance('# Spec')
spans.get(doc) // { start: 0, end: 6 }
```

### `parseLayoutBlocks`

```ts
parseLayoutBlocks(splitLines('# Title\n\nBody text'), 0, 4).length // 1
```

### `computeColumnIndent`

```ts
computeColumnIndent('\ttext') // 4
```

### `stripColumnIndent`

```ts
stripColumnIndent('\tcode', 2) // { text: '  code', offset: 1 }
```

### `isCommonMarkWhitespace`

```ts
isCommonMarkWhitespace(' ') // true
```

### `isCommonMarkPunctuation`

```ts
isCommonMarkPunctuation('(') // true
```

### `extractSetextLevel`

```ts
extractSetextLevel('===') // 1
```

### `extractListDelimiter`

```ts
extractListDelimiter('1) item') // ')'
```

### `scanLinkDestination`

```ts
scanLinkDestination('<a b>', 0, 5) // { value: 'a b', end: 5 }
```

### `scanLinkTitle`

```ts
scanLinkTitle('"a \\"b\\""', 0, 9) // { value: 'a "b"', end: 9 }
```

### `scanLinkResource`

```ts
scanLinkResource('(url "t")', 0, 9) // { href: 'url', title: 't', end: 9 }
```

### `scanLinkLabel`

```ts
scanLinkLabel('[a \\] b]', 0, 8) // { value: 'a \\] b', end: 8 }
```

### `normalizeLinkLabel`

```ts
normalizeLinkLabel(' Harbor\n Light ') // 'harbor light'
```

### `scanLinkDefinition`

```ts
scanLinkDefinition('[a]: /b "t"', 0) // { label: 'a', href: '/b', title: 't', end: 11 }
```

### `matchesAddressStart`

```ts
matchesAddressStart('(www.x.dev)', 1) // true
matchesAddressStart('"www.x.dev"', 1) // false
```

### `findAddressEnd`

```ts
findAddressEnd('www.x.dev/a. b', 0, 14) // 12
```

### `findDomainEnd`

```ts
findDomainEnd('www.a_b.c d', 0) // 9
```

### `locateAddress`

```ts
locateAddress('www.x.dev.', 0, 10) // { href: 'http://www.x.dev', close: 9, end: 9 }
```

### `locateMailbox`

```ts
locateMailbox('a@x.dev.', 1, 0, 8) // { href: 'mailto:a@x.dev', close: 7, end: 7 }
```

### `collectHeldAddresses`

```ts
const bounds = collectInlineBounds('[ www.x.dev', 0, 11)
collectHeldAddresses('[ www.x.dev', [{ index: 2, from: 0 }], bounds, 11).get(2)?.end // 11
```

### `locateAutolink`

```ts
locateAutolink('<a@x.dev>', 0, 9) // { href: 'mailto:a@x.dev', close: 8, end: 9 }
```

### `extractHTMLCondition`

```ts
extractHTMLCondition('<div class="a">') // 'block'
```

### `matchesHTMLClose`

```ts
matchesHTMLClose('a -->', 'comment') // true
```

### `locateHTMLTag`

```ts
locateHTMLTag('<a href="x">', 0, 12) // 12
```

### `collectBacktickRuns`

```ts
collectBacktickRuns('`a` ``', 0, 6).get(1) // 2
```

### `collectInlineBounds`

```ts
collectInlineBounds('[a](b)', 0, 6).links.get(0) // { href: 'b', close: 2, end: 6 }
```

### `deferInline`

```ts
const tasks = new Map<InlineNode[], MarkdownSource>()
deferInline({ text: 'a', segments: [] }, tasks) // []
```

### `drainInlines`

```ts
const tasks = new Map<InlineNode[], MarkdownSource>()
const children = deferInline({ text: 'a', segments: [] }, tasks)
drainInlines(tasks, new Map())
children // [{ element: 'text', value: 'a' }]
```

### `extractTaskMarker`

```ts
extractTaskMarker('[x] Weigh') // { checked: true, end: 4 }
extractTaskMarker('[x]') // undefined
```

### `matchesTaskItem`

```ts
const words: ParagraphNode = { element: 'paragraph', children: [{ element: 'text', value: 'a' }] }
matchesTaskItem({ element: 'entry', checked: false, children: [words] }) // true
matchesTaskItem({ element: 'entry', checked: false, children: [] }) // false
```

### `matchesMarkerEdge`

```ts
matchesMarkerEdge({ element: 'strike', children: [{ element: 'code', value: 'a' }] }, false) // true
matchesMarkerEdge({ element: 'strike', children: [{ element: 'text', value: 'a' }] }, false) // false
```

### `matchesRemovedTag`

```ts
matchesRemovedTag({ name: 'script', attributes: [], final: false, next: 8 }) // true
matchesRemovedTag({ name: 'b', attributes: [], final: false, next: 3 }) // false
```

### `scanMarkup`

```ts
scanMarkup('a<!-- b -->&amp;c') // ['a', '&c']
scanMarkup('<b title="a') // undefined
```

### `locateImpliedCloses`

```ts
locateImpliedCloses(
	'li',
	new Map([
		['ul', [0]],
		['li', [1]],
	]),
) // [[1, undefined]]
locateImpliedCloses(
	'li',
	new Map([
		['li', [0]],
		['ul', [1]],
	]),
) // [[0, 1]]
```

### `locateBrowserCloses`

```ts
locateBrowserCloses('h2', new Map([['h1', [0]]])) // [0]
locateBrowserCloses(
	'rt',
	new Map([
		['ruby', [0]],
		['p', [1]],
	]),
) // [1]
```

### `collectMarkup`

```ts
const nodes: readonly InlineNode[] = [
	{ element: 'tag', value: '<kbd>' },
	{ element: 'text', value: 'a' },
	{ element: 'tag', value: '</kbd>' },
	{ element: 'tag', value: '</p>' },
]
const [pieces, levels] = collectMarkup(nodes)
pieces.keys().toArray() // [0, 2]
levels // [0, 1, 1, 0]
```

### `projectMarkdownChildren`

```ts
const nodes: readonly InlineNode[] = [
	{ element: 'tag', value: '<kbd>' },
	{ element: 'text', value: 'a' },
	{ element: 'tag', value: '</kbd>' },
]
projectMarkdownChildren(nodes, [undefined, { category: 'text', value: 'a' }, undefined])
// [{ category: 'element', name: 'kbd', attributes: [], children: [{ category: 'text', value: 'a' }] }]
```

### `collapseSpaceWithinLines`

```ts
collapseSpaceWithinLines('a \n\t b  c\u00a0') // 'a\nb c\u00a0'
```

### `joinInlineLines`

```ts
joinInlineLines([{ element: 'text', value: 'a\nb' }, { element: 'break' }])
// [{ element: 'text', value: 'a b' }, { element: 'tag', value: '<br>' }]
```

### `normalizeBlockInlines`

```ts
normalizeBlockInlines(
	[{ element: 'tag', value: '<br>' }, { element: 'break' }, { element: 'text', value: 'a ' }],
	true,
)
// [{ element: 'tag', value: '<br>' }, { element: 'tag', value: '<br>' }, { element: 'text', value: 'a' }]
```

### `restoreLeadingBreak`

```ts
restoreLeadingBreak([
	{ element: 'tag', value: '<kbd>' },
	{ element: 'tag', value: '<br>' },
])
// [{ element: 'tag', value: '<kbd>' }, { element: 'break' }]
```

### `mergeCodeAndStrike`

```ts
mergeCodeAndStrike([
	{ element: 'code', value: 'a' },
	{ element: 'code', value: 'b' },
])
// [{ element: 'code', value: 'ab' }]
```

### `mergeVoidTagBlocks`

```ts
mergeVoidTagBlocks([
	{ element: 'html', value: '<br>' },
	{ element: 'html', value: '<br>' },
]).length // 1
```

### `inlinesToBlock`

```ts
inlinesToBlock([{ element: 'text', value: ' a ' }])
// { element: 'paragraph', children: [{ element: 'text', value: 'a' }] }
inlinesToBlock([{ element: 'tag', value: '<br>' }]) // { element: 'html', value: '<br>' }
```

### `flattenVisibleText`

```ts
flattenVisibleText({ element: 'html', value: '<dt>Berth <b>4</b></dt>' }) // 'Berth 4'
```

### `renderTightHTML`

```ts
const words: ParagraphNode = { element: 'paragraph', children: [{ element: 'text', value: 'a' }] }
renderTightHTML([words]) // 'a'
renderTightHTML([{ element: 'html', value: '<dd>' }, words, { element: 'html', value: '</dd>' }])
// '<dd><p>a</p></dd>'
```

### `tightenItems`

```ts
const words: ParagraphNode = { element: 'paragraph', children: [{ element: 'text', value: 'a' }] }
const terms: readonly BlockNode[] = [
	{ element: 'html', value: '<dl>' },
	{ element: 'html', value: '<dt>b</dt>' },
	{ element: 'html', value: '</dl>' },
]
tightenItems([{ element: 'entry', children: [words, ...terms] }])
// [{ element: 'entry', children: [words, { element: 'html', value: '<dl><dt>b</dt></dl>' }] }]
```

### `projectHTMLElement`

```ts
projectHTMLElement({ category: 'element', name: 'hr', attributes: [], children: [] }, []).blocks
// [{ element: 'rule' }]
```

### `collectTableSlots`

```ts
const [row] = listElements(parseDocument('<tr><td></td></tr>'))
const cell: MarkdownCell = { align: undefined, inlines: [{ element: 'text', value: 'a' }] }
row === undefined ? [] : collectTableSlots(row, [createProjection({ cells: [cell] })])
// [[row.children[0], cell]]
```

### `renderStartTag`

```ts
renderStartTag({
	category: 'element',
	name: 'abbr',
	attributes: [
		{ name: 'title', value: 'Berth' },
		{ name: 'onclick', value: 'x()' },
	],
	children: [],
}) // '<abbr title="Berth">'
```

### `projectHTMLBlock`

```ts
const element: ElementNode = { category: 'element', name: 'dt', attributes: [], children: [] }
const words: ParagraphNode = { element: 'paragraph', children: [{ element: 'text', value: 'a' }] }
projectHTMLBlock(element, [words], true) // [{ element: 'html', value: '<dt>a</dt>' }]
```

### `extractCheckbox`

`extractCheckbox` replaces `extractCheckedState`: read the state from the first member of its result, and the content from the second.

```ts
extractCheckbox([{ element: 'html', value: '<input type="checkbox" checked disabled>' }]) // [true, []]
extractCheckbox([{ element: 'rule' }]) // undefined
```

### `matchesPlainTable`

```ts
const page = parseDocument('<table><tr><td>a</td></tr></table>').children[0]
page?.category === 'element' ? matchesPlainTable(page) : false // false
```

### `listElements`

```ts
listElements(parseDocument('a<b>c</b>')).map(({ name }) => name) // ['b']
```

### `separateBlocks`

```ts
const page = parseDocument('<div>a</div><div>b</div>')
const words = createProjection({ inlines: [{ element: 'text', value: 'a' }], text: 'a' })
separateBlocks(page, [words, words]).map(({ blocks }) => blocks.length) // [1, 1]
```

### `matchesBlockGap`

```ts
const words: ParagraphNode = { element: 'paragraph', children: [{ element: 'text', value: 'a' }] }
matchesBlockGap(words, words) // true
matchesBlockGap(words, { element: 'rule' }) // false
```

### `matchesLooseItem`

```ts
const words: ParagraphNode = { element: 'paragraph', children: [{ element: 'text', value: 'a' }] }
matchesLooseItem({ element: 'entry', children: [words, words] }) // true
matchesLooseItem({ element: 'entry', children: [words] }) // false
```

### `matchesLooseList`

```ts
matchesLooseList({ element: 'list', ordered: false, start: 1, loose: true, items: [] }) // true
matchesLooseList({ element: 'list', ordered: false, start: 1, items: [] }) // false
```

### `renderLinkResource`

```ts
renderLinkResource({ href: 'a b', title: 'c' }) // '<a b> "c"'
```

### `collectEmphasisBounds`

```ts
collectEmphasisBounds('**text**', 0, 8).get(0) // { strong: true, open: 2, close: 6, end: 8 }
```

### `extractRomanOrdinal`

```ts
extractRomanOrdinal('IV') // 4
```

### `unwrapLayoutSources`

```ts
unwrapLayoutSources(splitLines('speci-\nfication')).text // 'specification'
```

### `isLayoutLabel`

```ts
isLayoutLabel('Peak Latency') // true
```

### `extractOutlineMarker`

```ts
extractOutlineMarker(splitLines('  (2) Details')[0])?.marker.ordinal // 2
```

### `extractSectionHeader`

```ts
extractSectionHeader(splitLines('## Scope')[0])?.level // 2
```

### `extractLayoutPair`

```ts
extractLayoutPair(splitLines('Target -- Metric')[0])?.direction // 'rotated'
```

### `splitBarePipeSources`

```ts
splitBarePipeSources(splitLines(' | a | b ')[0]).map((cell) => cell.text) // ['', ' a ', ' b']
```

### `matchesOuterPipeRow`

```ts
matchesOuterPipeRow(splitLines('| a | b |')[0]) // true
```

### `collectLayoutWhitespaceTable`

```ts
collectLayoutWhitespaceTable(splitLines('Name    Value\nAlpha   10\nBeta    20'), 0)?.table.rows
	.length // 2
```

### `collectLayoutStacked`

```ts
collectLayoutStacked(splitLines('Alpha\nBeta\n\n10\n20'), 0)?.stacked.interrupted // false
```

### `collectLayoutPipeTable`

```ts
collectLayoutPipeTable(splitLines('| a | b |\n| - | - |\n| 1 | 2 |'), 0).table.rows.length // 1
```

### `collectLayoutOutline`

```ts
collectLayoutOutline(splitLines('- a\n  1. b'), 0, 4).outline.entries.length // 1
```

### `collectLayoutCard`

```ts
collectLayoutCard(splitLines('Status\nReady'), 0, 4)?.card.structure // 'card'
```

### `listLayoutChildren`

```ts
listLayoutChildren({ structure: 'rule' }) // []
```

### `walkLayoutNodes`

```ts
const seen: string[] = []
walkLayoutNodes({ structure: 'document', children: [{ structure: 'rule' }] }, (n) =>
	seen.push(n.structure),
)
seen // ['document', 'rule']
```

### `flattenLayoutText`

```ts
flattenLayoutText({ structure: 'paragraph', source: { text: 'hello', segments: [] } }) // 'hello'
```

### `parseCSVLayout`

```ts
const parsed = parseCSVLayout('metric,value\nload,10')
parsed?.table.rows.length // 1
```

### `collectLayoutDefinitions`

```ts
collectLayoutDefinitions(splitLines('[g]: https://x.dev\n[n]: 42')).has(1) // false
```

### `scanDelimitedRecord`

```ts
scanDelimitedRecord(
	{ text: 'a,"b""c"\nd,1', segments: [{ offset: 0, start: 0, end: 12 }] },
	0,
)?.cells.map((c) => c.text)
// ['a', 'b"c']
```

### `collectLayoutCommaTable`

```ts
collectLayoutCommaTable(splitLines('metric,value\nload,10\nflow,20'), 0)?.table.rows.length // 2
```

### `extractGridCellText`

```ts
extractGridCellText(undefined, new Map()) // ''
```

### `isGridRowBlank`

```ts
isGridRowBlank(undefined, new Map()) // true
```

### `isLeadingParentheticalBannerRow`

```ts
isLeadingParentheticalBannerRow(undefined, new Map(), 3) // false
```

### `computeTableHeaderIndices`

```ts
computeTableHeaderIndices([], false).size // 0
```

### `isStandaloneSuffixCell`

```ts
isStandaloneSuffixCell('(3,660', ')') // true
```
