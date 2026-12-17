# Guides

A dual-axis index into this repository's guides, by concept and by directory.

## By concept

| Concept | Spec                       | Source                                                     | Tests                       |
| ------- | -------------------------- | ---------------------------------------------------------- | --------------------------- |
| Foundry | [`foundry.md`](foundry.md) | [`src/core`](../src/core)<br>[`src/server`](../src/server) | [`tests/src`](../tests/src) |

## By directory

| Directory    | Guide                      |
| ------------ | -------------------------- |
| `src/core`   | [`foundry.md`](foundry.md) |
| `src/server` | [`foundry.md`](foundry.md) |

The `src/bin` executable entrypoint is documented in [`foundry.md`](foundry.md#cli-reference-foundry) and [`README.md`](../README.md).

## Mirrored dependency guides

[`foundry.md`](foundry.md) is the only guide sourced here. Every other file in this directory is a
byte-identical mirror of a dependency's own guide, documenting that package's surface rather than
anything sourced in this repository, and kept here so a reader can follow a boundary this package
crosses without leaving the guide set.

The development dependencies carry the mirrors: [`guide.md`](guide.md) for `@orkestrel/guide`,
which powers this repository's guides-parity suite (`tests/guides.test.ts`), and
[`scaffold.md`](scaffold.md) for `@orkestrel/scaffold`, which supplies the shared file set,
configuration, and audit verbs. No runtime dependency's guide is mirrored here.

Refresh a mirror from its own repository rather than editing it here: a rewritten copy is a
translation, and no comparison against the fetched bytes can check it.
