import type { Plugin, ResolvedConfig, Rolldown } from 'vite'
import { parseSync, transformWithOxc, Visitor } from 'vite'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire, isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import {
	closeSync,
	constants as FS_CONSTANTS,
	existsSync,
	fstatSync,
	lstatSync,
	mkdtempSync,
	openSync,
	readFileSync,
	readSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import {
	basename,
	dirname,
	extname,
	isAbsolute,
	join,
	relative,
	resolve as resolvePath,
	sep,
} from 'node:path'

export function hasASCIIURLControl(value: string): boolean {
	return /[\p{Cc}--[\u0080-\u009f]]/v.test(value)
}

/**
 * Runs a producer once and returns its value, or `undefined` when the producer throws.
 *
 * @remarks
 * This leaf is vendored byte-identical to every workspace, so it imports no result helper and keeps
 * its own value-returning form.
 *
 * @param produce - The producer to run once.
 * @returns The producer's value, or `undefined` when it throws.
 * @example
 * ```ts
 * attemptValue(() => decodeURI('%E0%A4%A')) // undefined
 * attemptValue(() => decodeURI('%20')) // ' '
 * ```
 */
export function attemptValue<T>(produce: () => T): T | undefined {
	try {
		return produce()
	} catch {
		return undefined
	}
}

export const PACKAGE_MANIFEST_BYTES = 1_048_576
export const ENVIRONMENT_MODULE_BYTES = 8_388_608

/**
 * Throws on a CommonJS import-meta rewrite and forwards every other build log.
 *
 * @param level - The Rolldown log level.
 * @param log - The structured Rolldown log.
 * @param report - The active default log handler.
 * @returns Nothing.
 * @throws An error when Rolldown reports `EMPTY_IMPORT_META`.
 */
export function enforceBuildLog(
	level: Rolldown.LogLevel,
	log: Rolldown.RolldownLog,
	report: Rolldown.LogOrStringHandler,
): void {
	if (log.code === 'EMPTY_IMPORT_META') {
		throw new Error(`[orkestrel-build] ${log.message}`)
	}
	report(level, log)
}

export const WORKSPACE_ROOT = realpathSync.native(
	resolvePath(dirname(fileURLToPath(import.meta.url)), '..'),
)

/**
 * Resolves a Vite mode to a declared application.
 * @param mode - The requested mode; undefined, development, production, and test select browser.
 * @param applications - The declared application factories.
 * @returns The selected application name.
 * @throws Thrown when the selected application is not declared.
 * @example
 * ```ts
 * resolveApplication('test', { browser: true }) // 'browser'
 * ```
 */
export function resolveApplication<Application extends string>(
	mode: string | undefined,
	applications: Readonly<Record<Application, unknown>>,
): Application {
	const selected =
		mode === undefined || mode === 'development' || mode === 'production' || mode === 'test'
			? 'browser'
			: mode
	for (const name in applications) {
		if (Object.hasOwn(applications, name) && name === selected) return name
	}
	throw new Error(`The application mode "${selected}" is not declared.`)
}

/**
 * Computes the SHA-256 digest of a page with its build stamp line removed.
 * @param text - The page text, with or without its stamp line.
 * @returns The lowercase hexadecimal digest.
 * @example
 * ```ts
 * computeStamp('') // 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
 * computeStamp('abc') // 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
 * ```
 */
export function computeStamp(text: string): string {
	return createHash('sha256')
		.update(text.replace(/^[\t ]*<meta name="build-id" content="[^"\r\n]*" \/>\r?\n/gmu, ''))
		.digest('hex')
}

/**
 * Stamps a final inlined page with its content digest on a separate line.
 * @param html - The final page with a head closing on its own line.
 * @returns The page with exactly one build stamp line.
 * @throws Thrown when a stamp is malformed or repeated, or the head closing line is absent.
 * @example
 * ```ts
 * computeStamp(stampPage('abc\n</head>\n')) === computeStamp('abc\n</head>\n') // true
 * ```
 */
export function stampPage(html: string): string {
	const stamps = html.match(/<meta\b[^>]*\bname=["']build-id["'][^>]*>/gu) ?? []
	const lines = html.match(/^[\t ]*<meta name="build-id" content="[^"\r\n]*" \/>\r?\n/gmu) ?? []
	if (stamps.length > 1 || stamps.length !== lines.length) {
		throw new Error('A showcase page must carry at most one well-formed build stamp line.')
	}
	const text = html.replace(/^[\t ]*<meta name="build-id" content="[^"\r\n]*" \/>\r?\n/gmu, '')
	const close = /^[\t ]*<\/head>[\t ]*(?:\r?\n|$)/mu.exec(text)
	if (close === null) throw new Error('A showcase page must close its head on its own line.')
	return `${text.slice(0, close.index)}\t\t<meta name="build-id" content="${computeStamp(text)}" />\n${text.slice(close.index)}`
}

/**
 * Carries the `blocking="render"` attribute of an authored entry script to the built page.
 * @param source - The authored page.
 * @param page - The built page, whose entry script the bundler wrote again.
 * @returns The built page with the attribute on its first module script when the authored page
 * declares it, and the built page unchanged otherwise.
 * @example
 * ```ts
 * applyRenderHold(
 * 	'<script type="module" blocking="render" src="/main.ts"></script>',
 * 	'<script type="module" crossorigin src="/main.js"></script>',
 * ) // '<script type="module" blocking="render" crossorigin src="/main.js"></script>'
 * ```
 */
export function applyRenderHold(source: string, page: string): string {
	const authored = source.replace(/<!--[\s\S]*?-->/gu, '').match(/<script\b[^>]*>/giu) ?? []
	const declared = authored.some(
		(tag) => /\stype=["']?module\b/iu.test(tag) && /\sblocking=["']?render\b/iu.test(tag),
	)
	if (!declared) return page
	return page.replace(/<script\b[^>]*\stype="module"[^>]*>/iu, (tag) =>
		/\sblocking=/iu.test(tag)
			? tag
			: tag.replace('type="module"', 'type="module" blocking="render"'),
	)
}

/**
 * Creates the build plugin that keeps the render blocking of an authored entry script.
 * @returns A build-only plugin that applies {@link applyRenderHold} after the bundler writes
 * its entry tags.
 * @example
 * ```ts
 * renderHold().name // 'orkestrel-render-hold'
 * ```
 */
export function renderHold(): Plugin {
	return {
		name: 'orkestrel-render-hold',
		apply: 'build',
		transformIndexHtml: {
			order: 'post',
			handler: (page, { filename }) => applyRenderHold(readFileSync(filename, 'utf8'), page),
		},
	}
}

export interface ShowcaseHTMLAttribute {
	readonly name: string
	readonly value: string
	readonly quote: '"' | "'" | undefined
	readonly start: number
	readonly end: number
}

export interface ShowcaseCSPDirective {
	readonly rawName: string
	readonly name: string
	readonly tokens: readonly string[]
	readonly raw: string
}

export const SHOWCASE_JS_MIME_TYPES: ReadonlySet<string> = new Set([
	'text/javascript',
	'application/javascript',
	'text/ecmascript',
	'application/ecmascript',
	'application/x-javascript',
	'text/jscript',
	'text/livescript',
	'text/javascript1.0',
	'text/javascript1.1',
	'text/javascript1.2',
	'text/javascript1.3',
	'text/javascript1.4',
	'text/javascript1.5',
])

export const SHOWCASE_HTML_TOKEN_PATTERN =
	/<!--[\s\S]*?(?:-->|$)|(?<scriptOpen><script(?:>|[\s/](?:[^>"']|"[^"]*"|'[^']*')*>))(?<scriptBody>[\s\S]*?)<\/script(?:[\s/][^>]*)?>|(?<styleOpen><style(?:>|[\s/](?:[^>"']|"[^"]*"|'[^']*')*>))(?<styleBody>[\s\S]*?)<\/style(?:[\s/][^>]*)?>|(?<metaTag><meta(?:>|[\s/](?:[^>"']|"[^"]*"|'[^']*')*>))|(?<boundary><\/head(?:[\s/][^>]*)?>|<body(?:>|[\s/](?:[^>"']|"[^"]*"|'[^']*')*>))/giu

/**
 * Extracts HTML attributes with their quoted value ranges from an opening tag.
 * @param tag - The opening HTML tag text.
 * @param prefixLength - The character length of the opening tag prefix before its attributes.
 * @returns The extracted attributes in source order.
 * @example
 * ```ts
 * extractShowcaseAttributes('<script type="module">', '<script'.length).map((a) => a.name) // ['type']
 * ```
 */
export function extractShowcaseAttributes(
	tag: string,
	prefixLength: number,
): readonly ShowcaseHTMLAttribute[] {
	const inner = tag.slice(prefixLength, -1)
	return [
		...inner.matchAll(
			/([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu,
		),
	].flatMap((match) => {
		const rawName = match[1]
		if (rawName === undefined) return []
		const quote: '"' | "'" | undefined =
			match[2] !== undefined ? '"' : match[3] !== undefined ? "'" : undefined
		const value = match[2] ?? match[3] ?? match[4] ?? ''
		const end = prefixLength + match.index + match[0].length
		const start = quote === undefined ? end - value.length : end - value.length - 2
		return [{ name: rawName.toLowerCase(), value, quote, start, end }]
	})
}

/**
 * Checks whether an opening script tag denotes an inline executable script.
 * @param openTag - The opening script tag text.
 * @returns True if the script carries no `src` attribute and uses an executable or absent `type`.
 * @example
 * ```ts
 * isShowcaseExecutableScript('<script type="module">') // true
 * isShowcaseExecutableScript('<script type="application/json">') // false
 * ```
 */
export function isShowcaseExecutableScript(openTag: string): boolean {
	const attributes = extractShowcaseAttributes(openTag, '<script'.length)
	if (attributes.some((attribute) => attribute.name === 'src')) return false
	const typeAttribute = attributes.find((attribute) => attribute.name === 'type')
	if (typeAttribute === undefined) return true
	const normalized = typeAttribute.value.trim().toLowerCase()
	if (
		normalized === '' ||
		normalized === 'module' ||
		normalized === 'importmap' ||
		normalized === 'speculationrules'
	) {
		return true
	}
	const [essence = ''] = normalized.split(';')
	return SHOWCASE_JS_MIME_TYPES.has(essence.trim())
}

/**
 * Computes the single-quoted CSP SHA-256 hash token for an inline script or style body.
 * @param body - The raw inline element text.
 * @returns The `'sha256-<base64>'` CSP source expression after HTML5 newline normalization.
 * @example
 * ```ts
 * computeShowcaseHash('a\r\nb') === computeShowcaseHash('a\nb') // true
 * ```
 */
export function computeShowcaseHash(body: string): string {
	const normalized = body.replaceAll(/\r\n?/gu, '\n')
	const digest = createHash('sha256').update(normalized, 'utf8').digest('base64')
	return `'sha256-${digest}'`
}

/**
 * Extracts semicolon-delimited CSP directives from a policy string in source order.
 * @param content - The Content-Security-Policy attribute value.
 * @returns The non-empty directives with lowercased lookup names and whitespace-split tokens.
 * @example
 * ```ts
 * extractShowcaseDirectives("default-src 'self'; script-src 'self'").map((d) => d.name) // ['default-src', 'script-src']
 * ```
 */
export function extractShowcaseDirectives(content: string): readonly ShowcaseCSPDirective[] {
	return content
		.split(';')
		.map((part) => part.trim())
		.filter((part) => part.length > 0)
		.map((raw) => {
			const [rawName = '', ...tokens] = raw.split(/\s+/u)
			return {
				rawName,
				name: rawName.toLowerCase(),
				tokens,
				raw,
			}
		})
}

/**
 * Merges current SHA-256 hashes into a directive token list unless `'unsafe-inline'` or `'none'` is set.
 * @param tokens - The existing source expression tokens of the directive.
 * @param hashes - The single-quoted `'sha256-...'` hashes to append.
 * @returns The updated token list, or `undefined` when the directive stays untouched.
 * @example
 * ```ts
 * mergeShowcaseTokens(["'self'", "'sha256-old'"], ["'sha256-new'"]) // ["'self'", "'sha256-new'"]
 * ```
 */
export function mergeShowcaseTokens(
	tokens: readonly string[],
	hashes: readonly string[],
): readonly string[] | undefined {
	if (
		tokens.some((token) => {
			const lower = token.toLowerCase()
			return lower === "'unsafe-inline'" || lower === "'none'"
		})
	) {
		return undefined
	}
	const retained = tokens.filter(
		(token) => token.toLowerCase() !== "'none'" && !/^'sha256-[^'\s]+'$/iu.test(token),
	)
	return [...retained, ...hashes]
}

/**
 * Updates or derives the effective CSP directive for inline script or style hashes.
 * @param directives - The parsed CSP directives of one policy meta tag.
 * @param elemName - The element-specific directive name (`script-src-elem` or `style-src-elem`).
 * @param srcName - The fallback directive name (`script-src` or `style-src`).
 * @param hashes - The deduplicated inline element hashes.
 * @returns The updated directive list, or the input list unchanged when no edit applies.
 * @example
 * ```ts
 * applyShowcaseHashes(extractShowcaseDirectives("default-src 'self'"), 'script-src-elem', 'script-src', ["'sha256-a'"]).length // 2
 * ```
 */
export function applyShowcaseHashes(
	directives: readonly ShowcaseCSPDirective[],
	elemName: string,
	srcName: string,
	hashes: readonly string[],
): readonly ShowcaseCSPDirective[] {
	if (hashes.length === 0) return directives
	const elemIndex = directives.findIndex((directive) => directive.name === elemName)
	const srcIndex = directives.findIndex((directive) => directive.name === srcName)
	const defaultIndex = directives.findIndex((directive) => directive.name === 'default-src')
	if (elemIndex >= 0 || srcIndex >= 0) {
		const targetIndex = elemIndex >= 0 ? elemIndex : srcIndex
		const target = directives[targetIndex]
		if (target === undefined) return directives
		const updatedTokens = mergeShowcaseTokens(target.tokens, hashes)
		if (updatedTokens === undefined) return directives
		const unchanged =
			updatedTokens.length === target.tokens.length &&
			updatedTokens.every((token, index) => token === target.tokens[index])
		if (unchanged) return directives
		return directives.map((directive, index) =>
			index === targetIndex
				? {
						...directive,
						tokens: updatedTokens,
						raw: [directive.rawName, ...updatedTokens].join(' '),
					}
				: directive,
		)
	}
	if (defaultIndex >= 0) {
		const base = directives[defaultIndex]
		if (base === undefined) return directives
		const updatedTokens = mergeShowcaseTokens(base.tokens, hashes)
		if (updatedTokens === undefined) return directives
		return [
			...directives,
			{
				rawName: srcName,
				name: srcName,
				tokens: updatedTokens,
				raw: [srcName, ...updatedTokens].join(' '),
			},
		]
	}
	return directives
}

/**
 * Rewrites a Content-Security-Policy string with inline script and style SHA-256 hashes.
 * @param content - The raw Content-Security-Policy attribute value.
 * @param scriptHashes - The deduplicated inline script `'sha256-...'` tokens.
 * @param styleHashes - The deduplicated inline style `'sha256-...'` tokens.
 * @returns The updated policy value, or the input unchanged when no directive changes.
 * @example
 * ```ts
 * rewriteShowcasePolicy("script-src 'self'", ["'sha256-abc'"], []) // "script-src 'self' 'sha256-abc'"
 * ```
 */
export function rewriteShowcasePolicy(
	content: string,
	scriptHashes: readonly string[],
	styleHashes: readonly string[],
): string {
	const initial = extractShowcaseDirectives(content)
	const afterScripts = applyShowcaseHashes(initial, 'script-src-elem', 'script-src', scriptHashes)
	const afterStyles = applyShowcaseHashes(afterScripts, 'style-src-elem', 'style-src', styleHashes)
	if (afterStyles === initial) return content
	return afterStyles.map((directive) => directive.raw).join('; ')
}

/**
 * Rewrites a meta tag in place when it declares a Content-Security-Policy whose directives admit hashes.
 * @param tag - The opening meta tag text.
 * @param scriptHashes - The deduplicated inline script `'sha256-...'` tokens.
 * @param styleHashes - The deduplicated inline style `'sha256-...'` tokens.
 * @returns The updated meta tag, or the input tag unchanged when no policy directive changes.
 * @example
 * ```ts
 * rewriteShowcaseMeta('<meta http-equiv="Content-Security-Policy" content="script-src \'self\'">', ["'sha256-a'"], [])
 * // '<meta http-equiv="Content-Security-Policy" content="script-src \'self\' \'sha256-a\'">'
 * ```
 */
export function rewriteShowcaseMeta(
	tag: string,
	scriptHashes: readonly string[],
	styleHashes: readonly string[],
): string {
	const attributes = extractShowcaseAttributes(tag, '<meta'.length)
	const httpEquiv = attributes.find((attribute) => attribute.name === 'http-equiv')
	if (
		httpEquiv === undefined ||
		httpEquiv.value.trim().toLowerCase() !== 'content-security-policy'
	) {
		return tag
	}
	const contentAttribute = attributes.find((attribute) => attribute.name === 'content')
	if (contentAttribute === undefined || contentAttribute.quote === undefined) {
		return tag
	}
	const updated = rewriteShowcasePolicy(contentAttribute.value, scriptHashes, styleHashes)
	if (updated === contentAttribute.value) return tag
	const replacement = updated.includes("'")
		? `"${updated.replaceAll('"', '&quot;')}"`
		: `${contentAttribute.quote}${updated}${contentAttribute.quote}`
	return `${tag.slice(0, contentAttribute.start)}${replacement}${tag.slice(contentAttribute.end)}`
}

/**
 * Rewrites Content-Security-Policy meta tags inside the document head with SHA-256 hashes of inline scripts and styles.
 * @param html - The showcase HTML document text.
 * @returns The HTML document with matching head CSP directives updated for inline scripts and styles.
 * @example
 * ```ts
 * hashShowcasePolicy('<head><meta http-equiv="Content-Security-Policy" content="script-src \'self\'"></head><script>1</script>')
 * ```
 */
export function hashShowcasePolicy(html: string): string {
	const tokens = [...html.matchAll(SHOWCASE_HTML_TOKEN_PATTERN)]
	const headLimit =
		tokens.find((token) => token.groups?.boundary !== undefined)?.index ?? html.length
	const scriptHashes = [
		...new Set(
			tokens.flatMap((token) => {
				const openTag = token.groups?.scriptOpen
				const body = token.groups?.scriptBody
				if (openTag === undefined || body === undefined || body.length === 0) return []
				return isShowcaseExecutableScript(openTag) ? [computeShowcaseHash(body)] : []
			}),
		),
	]
	const styleHashes = [
		...new Set(
			tokens.flatMap((token) => {
				const body = token.groups?.styleBody
				return body !== undefined && body.length > 0 ? [computeShowcaseHash(body)] : []
			}),
		),
	]
	if (scriptHashes.length === 0 && styleHashes.length === 0) return html
	const edits = tokens.flatMap((token) => {
		const metaTag = token.groups?.metaTag
		if (metaTag === undefined || token.index >= headLimit) return []
		const replacement = rewriteShowcaseMeta(metaTag, scriptHashes, styleHashes)
		return replacement === metaTag
			? []
			: [{ start: token.index, end: token.index + metaTag.length, replacement }]
	})
	if (edits.length === 0) return html
	const parts = edits.flatMap((edit, index) => {
		const previousEnd = index === 0 ? 0 : (edits[index - 1]?.end ?? 0)
		return [html.slice(previousEnd, edit.start), edit.replacement]
	})
	const tailStart = edits.at(-1)?.end ?? 0
	return `${parts.join('')}${html.slice(tailStart)}`
}

export function fileSystemPath(pathname: string): string {
	if (!pathname.startsWith('/@fs/')) return pathname
	const candidate = pathname.slice('/@fs/'.length)
	// Vite URL normalization can collapse the leading slash of a POSIX absolute path.
	return candidate.startsWith('/') || /^[A-Za-z]:[\\/]/.test(candidate)
		? candidate
		: `/${candidate}`
}

export function physicalPath(path: string): string {
	const [pathWithoutQuery] = path.split('?')
	const candidate = fileSystemPath(pathWithoutQuery ?? path)
	const physicalCandidate = /^file:/i.test(candidate) ? fileURLToPath(candidate) : candidate
	const absoluteCandidate =
		physicalCandidate.length === 0
			? WORKSPACE_ROOT
			: isAbsolute(physicalCandidate)
				? physicalCandidate
				: resolvePath(WORKSPACE_ROOT, physicalCandidate)
	return existsSync(absoluteCandidate) ? realpathSync.native(absoluteCandidate) : absoluteCandidate
}

export function sourceFallback(importer: string, source: string): string {
	return /^file:/i.test(source) ? fileURLToPath(source) : resolvePath(dirname(importer), source)
}

export function workspacePath(path: string): string | undefined {
	const relativePath = relative(WORKSPACE_ROOT, physicalPath(path)).replaceAll('\\', '/')
	if (relativePath === '..' || relativePath.startsWith('../') || isAbsolute(relativePath)) {
		return undefined
	}
	return relativePath
}

export function isBoundaryExemptModule(id: string): boolean {
	const normalizedId = id.replaceAll('\\', '/')
	const [path] = normalizedId.split(/[?#]/)
	if (
		path === undefined ||
		normalizedId.startsWith('\0') ||
		normalizedId.includes('virtual:') ||
		normalizedId === '@vite/client' ||
		normalizedId === '@vite/env' ||
		normalizedId.startsWith('/@id/') ||
		normalizedId.startsWith('/@vite/') ||
		normalizedId.startsWith('/__vite') ||
		normalizedId.startsWith('/__vitest') ||
		normalizedId.startsWith('@vitest/browser') ||
		normalizedId.includes('/@vitest/browser/')
	) {
		return true
	}
	const physicalId = attemptValue(() => physicalPath(id).replaceAll('\\', '/'))
	return (physicalId === undefined ? [path] : [path, physicalId]).some((candidate) =>
		candidate.split('/').some((segment) => segment.toLowerCase() === 'node_modules'),
	)
}

export function isWorkspaceBoundaryModule(id: string): boolean {
	if (isBoundaryExemptModule(id)) return false
	const normalizedId = id.replaceAll('\\', '/')
	const [path] = normalizedId.split(/[?#]/)
	if (path === undefined) return false
	const system = fileSystemPath(path)
	const candidate = /^file:/i.test(system) ? attemptValue(() => fileURLToPath(system)) : system
	if (candidate === undefined) return false
	const rootRelative = /^\/(?:app|src)\/(?:core|browser|server|vue)\//.test(candidate)
	const absoluteCandidate = rootRelative
		? resolvePath(WORKSPACE_ROOT, candidate.slice(1))
		: isAbsolute(candidate)
			? candidate
			: resolvePath(WORKSPACE_ROOT, candidate)
	const relativeId = relative(WORKSPACE_ROOT, absoluteCandidate).replaceAll('\\', '/')
	return (
		relativeId !== '..' &&
		!relativeId.startsWith('../') &&
		!isAbsolute(relativeId) &&
		/^(?:app|src)\/(?:core|browser|server|vue)\//.test(relativeId)
	)
}

export function isOutsideWorkspacePath(path: string): boolean {
	const [pathWithoutQuery] = path.split('?')
	if (pathWithoutQuery === undefined) return false
	return isAbsolute(fileSystemPath(pathWithoutQuery))
}

export function containedPath(root: string, target: string): boolean {
	const relativePath = relative(root, target)
	return (
		relativePath === '' ||
		(relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
	)
}

export function packageNameOf(source: string): string | undefined {
	const [sourcePath] = source.replaceAll('\\', '/').split(/[?#]/)
	if (
		sourcePath === undefined ||
		sourcePath.length === 0 ||
		sourcePath.startsWith('.') ||
		sourcePath.startsWith('/') ||
		sourcePath.startsWith('#') ||
		sourcePath.startsWith('file:') ||
		/^[A-Za-z]:\//.test(sourcePath) ||
		isBuiltin(sourcePath)
	) {
		return undefined
	}
	const segments = sourcePath.split('/')
	if (sourcePath.startsWith('@')) {
		const [scope, name] = segments
		return scope === undefined || name === undefined ? undefined : `${scope}/${name}`
	}
	return segments[0]
}

/**
 * Fills a buffer from an open file handle until the handle ends, and reports how many bytes it read.
 *
 * @param handle - The open file descriptor.
 * @param bytes - The buffer to fill; its length is the read ceiling.
 * @param offset - The count of bytes already read into the buffer.
 * @param limit - The largest total count the file may hold.
 * @returns The total count read when the handle ends, or `undefined` when the count passes `limit`.
 */
export function readHandleBytes(
	handle: number,
	bytes: Buffer,
	offset: number,
	limit: number,
): number | undefined {
	const count = readSync(handle, bytes, offset, bytes.length - offset, null)
	if (count === 0) return offset
	const total = offset + count
	return total > limit ? undefined : readHandleBytes(handle, bytes, total, limit)
}

export function readBoundedFile(path: string, limit: number): string | undefined {
	if (!existsSync(path)) return undefined
	try {
		const status = lstatSync(path)
		if (!status.isFile() || status.isSymbolicLink() || status.nlink !== 1 || status.size > limit) {
			return undefined
		}
		const handle = openSync(path, FS_CONSTANTS.O_RDONLY | FS_CONSTANTS.O_NOFOLLOW)
		try {
			const current = fstatSync(handle)
			if (
				!current.isFile() ||
				current.nlink !== 1 ||
				current.dev !== status.dev ||
				current.ino !== status.ino ||
				current.size !== status.size ||
				current.mtimeMs !== status.mtimeMs ||
				current.ctimeMs !== status.ctimeMs
			) {
				return undefined
			}
			const bytes = Buffer.allocUnsafe(current.size + 1)
			const offset = readHandleBytes(handle, bytes, 0, current.size)
			if (offset === undefined) return undefined
			const final = fstatSync(handle)
			if (
				!final.isFile() ||
				final.nlink !== 1 ||
				final.dev !== current.dev ||
				final.ino !== current.ino ||
				final.size !== current.size ||
				final.size !== offset ||
				final.mtimeMs !== current.mtimeMs ||
				final.ctimeMs !== current.ctimeMs
			) {
				return undefined
			}
			return bytes.toString('utf8', 0, offset)
		} finally {
			closeSync(handle)
		}
	} catch {
		return undefined
	}
}

export function packageManifestName(directory: string): string | undefined {
	const content = readBoundedFile(resolvePath(directory, 'package.json'), PACKAGE_MANIFEST_BYTES)
	if (content === undefined) return undefined
	try {
		const manifest: unknown = JSON.parse(content)
		if (typeof manifest !== 'object' || manifest === null) return undefined
		const manifestName = Object.getOwnPropertyDescriptor(manifest, 'name')?.value
		return typeof manifestName === 'string' && packageNameOf(manifestName) === manifestName
			? manifestName
			: undefined
	} catch {
		return undefined
	}
}

export function isPackageBoundary(directory: string): boolean {
	const segments = directory.replaceAll('\\', '/').split('/')
	const nodeModules = segments.findLastIndex((segment) => segment.toLowerCase() === 'node_modules')
	if (nodeModules < 0) return false
	const packageSegments = segments.slice(nodeModules + 1)
	return (
		(packageSegments.length === 1 && packageSegments[0]?.startsWith('@') === false) ||
		(packageSegments.length === 2 &&
			packageSegments[0]?.startsWith('@') === true &&
			packageSegments[1]?.length !== 0)
	)
}

/**
 * Finds the nearest directory, starting at the given one, that is a package boundary or holds a
 * `package.json`.
 *
 * @param current - The directory to start from.
 * @returns That directory, or `undefined` when none up to the filesystem root qualifies.
 */
export function findPackageDirectory(current: string): string | undefined {
	if (isPackageBoundary(current) || existsSync(resolvePath(current, 'package.json'))) {
		return current
	}
	const parent = dirname(current)
	return parent === current ? undefined : findPackageDirectory(parent)
}

/**
 * Checks whether a path names an existing directory.
 *
 * @remarks
 * Reads presence through `existsSync`, which answers `false` for an absent path and for a path
 * beneath a file on every host; `lstatSync` with `throwIfNoEntry: false` returns `undefined` for
 * the second on Windows (`ENOENT`) and throws on Linux (`ENOTDIR`).
 *
 * @param path - The path to check.
 * @returns True if the path names an existing directory; false otherwise.
 * @example
 * ```ts
 * isDirectoryPath(process.cwd()) // true
 * ```
 */
export function isDirectoryPath(path: string): boolean {
	return existsSync(path) && lstatSync(path).isDirectory()
}

export function packageRootOf(packageName: string, resolvedPath: string): string | undefined {
	const physical = physicalPath(resolvedPath)
	const directory = findPackageDirectory(isDirectoryPath(physical) ? physical : dirname(physical))
	return directory !== undefined && packageManifestName(directory) === packageName
		? realpathSync.native(directory)
		: undefined
}

export function packageRootForResolved(resolvedPath: string): string | undefined {
	const physical = physicalPath(resolvedPath)
	const directory = findPackageDirectory(isDirectoryPath(physical) ? physical : dirname(physical))
	return directory !== undefined && packageManifestName(directory) !== undefined
		? realpathSync.native(directory)
		: undefined
}

export function isStylesheetPath(path: string): boolean {
	return /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)(?:[?#]|$)/.test(path)
}

/**
 * Defines the manifest peers, refused packages, and published sibling entries for a build.
 * @example Refuse framework imports until a peer is declared
 * ```ts
 * const options: ExternalOptions = { peers: [], refused: ['vue', '@vue/'], siblings: [] }
 * ```
 */
export interface ExternalOptions {
	readonly peers: readonly string[]
	readonly refused: readonly string[]
	readonly siblings: readonly string[]
}

/**
 * Resolves whether a build leaves a module external under its manifest and face boundaries.
 * @param id - The module identifier supplied by the bundler.
 * @param options - The peer names, refused package names or scope prefixes, and sibling entries.
 * @returns True if the module stays external; false if the build bundles it.
 * @throws Thrown when an import names a refused scope or a refused package without an admitting peer.
 * @remarks
 * A peer admits its own subpaths. A refused scope remains refused even when a package inside it
 * is a peer. Node builtins and fleet packages retain their published identities. Workspace aliases
 * resolve before a sibling entry can be recognized.
 * @example Externalize a declared peer
 * ```ts
 * resolveExternal('vue/runtime-dom', { peers: ['vue'], refused: ['vue', '@vue/'], siblings: [] })
 * // true
 * ```
 */
export function resolveExternal(id: string, options: ExternalOptions): boolean {
	const peer = options.peers.some((name) => id === name || id.startsWith(`${name}/`))
	const refused = options.refused.find((name) =>
		name.endsWith('/') ? id.startsWith(name) : id === name || id.startsWith(`${name}/`),
	)
	if (refused?.endsWith('/')) {
		throw new Error(
			`[orkestrel-build] The import ${id} is refused; import from ${refused.slice(1, -1)} instead of the ${refused} implementation scope.`,
		)
	}
	if (refused !== undefined && !peer) {
		throw new Error(
			`[orkestrel-build] The import ${id} is refused; declare its public package in peerDependencies with peerDependenciesMeta marking it optional.`,
		)
	}
	if (id.startsWith('@src/') || id.startsWith('@app/')) return false
	return (
		id.startsWith('node:') ||
		id.startsWith('@orkestrel/') ||
		peer ||
		options.siblings.some((sibling) => sibling.replaceAll('\\', '/') === id.replaceAll('\\', '/'))
	)
}

export function environmentPathError(owner: string, target: string): string | undefined {
	const targetApplication = target.startsWith('app/')
	const targetBrowser = /^(?:app|src)\/(?:browser|vue)\//.test(target)
	const targetServer = target.startsWith('app/server/') || target.startsWith('src/server/')
	const stylesheet = isStylesheetPath(target)
	if (owner.startsWith('src/') && targetApplication) {
		return 'Published modules cannot depend on private application modules'
	}
	if (owner.endsWith('/core') && (stylesheet || targetBrowser || targetServer)) {
		return 'Core modules must remain host-independent'
	}
	if ((owner.endsWith('/browser') || owner.endsWith('/vue')) && targetServer) {
		return 'Browser modules cannot depend on Node or server-only modules'
	}
	if (owner.endsWith('/server') && (stylesheet || targetBrowser)) {
		return 'Server modules cannot depend on Vue or browser-only modules'
	}
	return undefined
}

export function environmentSourceError(owner: string, source: string): string | undefined {
	const normalizedSource = source.replaceAll('\\', '/')
	if (hasASCIIURLControl(normalizedSource)) {
		return 'Environment module URLs cannot contain ASCII controls'
	}
	const [sourcePath] = normalizedSource.split(/[?#]/)
	const builtin = sourcePath !== undefined && isBuiltin(sourcePath)
	const unsupportedScheme =
		sourcePath !== undefined &&
		/^[A-Za-z][A-Za-z0-9+.-]*:/.test(sourcePath) &&
		!builtin &&
		!/^file:/i.test(sourcePath) &&
		!/^[A-Za-z]:\//.test(sourcePath)
	const browserPackage =
		/^(?:(?:vue|vite)(?:[/?#]|$)|@(?:vue|vitejs)\/|@(?:app|src)\/(?:browser|vue)(?:[/?#]|$)|@orkestrel\/[^/]+\/(?:browser|vue)(?:[/?#]|$))/.test(
			normalizedSource,
		)
	const serverPackage =
		/^(?:@(?:app|src)\/server(?:[/?#]|$)|@orkestrel\/[^/]+\/server(?:[/?#]|$))/.test(
			normalizedSource,
		)
	const stylesheet = isStylesheetPath(normalizedSource)
	if (unsupportedScheme) return 'Environment modules cannot import non-Node URL schemes'
	if (owner.startsWith('src/') && /^@app(?:[/?#]|$)/.test(normalizedSource)) {
		return 'Published modules cannot depend on private application modules'
	}
	if (owner.endsWith('/core') && (builtin || browserPackage || serverPackage || stylesheet)) {
		return 'Core modules must remain host-independent'
	}
	if ((owner.endsWith('/browser') || owner.endsWith('/vue')) && (builtin || serverPackage)) {
		return 'Browser modules cannot depend on Node or server-only modules'
	}
	if (owner.endsWith('/server') && (browserPackage || stylesheet)) {
		return 'Server modules cannot depend on Vue or browser-only modules'
	}
	return undefined
}

/**
 * Holds what a build plugin reads from the resolved Vite configuration after `configResolved` ran.
 *
 * @remarks
 * Vite runs a plugin hook with its own context as `this`, so a plugin cannot keep this state on
 * itself. Each plugin factory owns one instance and fills it from `configResolved`; before that hook
 * runs, the instance holds the workspace defaults. The environment boundary plugin also keeps the
 * physical package roots it has admitted here, because they outlive each hook call. The admitted
 * roots are read through `locate` and never returned.
 */
export class BuildState {
	#build = false
	#output: string
	#root = WORKSPACE_ROOT
	#entries: Readonly<Record<string, string>> = {}
	readonly #trusted = new Set<string>()

	constructor(output = WORKSPACE_ROOT) {
		this.#output = output
	}

	/** Whether the resolved command is a build. */
	get build(): boolean {
		return this.#build
	}

	/** The absolute build output directory. */
	get output(): string {
		return this.#output
	}

	/** The physical project root. */
	get root(): string {
		return this.#root
	}

	/** The library entry paths by entry name, empty when the build has none. */
	get entries(): Readonly<Record<string, string>> {
		return this.#entries
	}

	/**
	 * Admits one physical package root.
	 *
	 * @param root - The physical package root to admit.
	 */
	trust(root: string): void {
		this.#trusted.add(root)
	}

	/**
	 * Finds the admitted package root that contains a path.
	 *
	 * @param target - The path to place, followed through links to its physical location.
	 * @returns The first admitted root, in admission order, that contains the path, or `undefined`
	 * when none does.
	 */
	locate(target: string): string | undefined {
		const physical = physicalPath(target)
		return [...this.#trusted].find((root) => containedPath(root, physical))
	}

	/**
	 * Reads the command, output directory, project root, and library entries from a resolved config.
	 *
	 * @remarks
	 * A single-path entry and each member of an entry list take their file's stem as their name.
	 *
	 * @param config - The resolved Vite configuration.
	 */
	resolve(config: ResolvedConfig): void {
		this.#build = config.command === 'build'
		this.#output = resolvePath(config.root, config.build.outDir)
		this.#root = physicalPath(config.root)
		const entry = config.build.lib === false ? {} : config.build.lib.entry
		this.#entries =
			typeof entry === 'string' || Array.isArray(entry)
				? Object.fromEntries([entry].flat().map((path) => [basename(path, extname(path)), path]))
				: { ...entry }
	}
}

export function enforceOutputPath(configured: string, expected: string): void {
	if (relative(expected, configured) !== '') {
		throw new Error(
			'[orkestrel-output-boundary] Build output must use its exact configured workspace directory',
		)
	}
	const workspaceRelative = relative(WORKSPACE_ROOT, expected)
	if (
		workspaceRelative === '..' ||
		workspaceRelative.startsWith(`..${sep}`) ||
		isAbsolute(workspaceRelative)
	) {
		throw new Error('[orkestrel-output-boundary] Build output must remain inside the workspace')
	}
	const segments = workspaceRelative.split(sep)
	for (const [index, segment] of segments.entries()) {
		if (segment.length === 0) continue
		const current = resolvePath(WORKSPACE_ROOT, ...segments.slice(0, index + 1))
		if (!existsSync(current)) continue
		const status = lstatSync(current)
		if (status.isSymbolicLink() || !status.isDirectory()) {
			throw new Error(
				'[orkestrel-output-boundary] Build output and its existing parents must be real directories',
			)
		}
		if (workspacePath(realpathSync.native(current)) === undefined) {
			throw new Error('[orkestrel-output-boundary] Build output must remain inside the workspace')
		}
	}
}

export function outputBoundary(output: string): Plugin {
	const expected = resolvePath(WORKSPACE_ROOT, output)
	const state = new BuildState(expected)
	return {
		name: 'orkestrel-output-boundary',
		enforce: 'pre',
		configResolved(config) {
			if (config.publicDir !== '') {
				throw new Error(
					'[orkestrel-output-boundary] Public directories are disabled; every output must come from the audited graph',
				)
			}
			if (
				output.endsWith('/browser') &&
				config.build.lib === false &&
				config.build.assetsInlineLimit !== 0
			) {
				throw new Error(
					'[orkestrel-output-boundary] Browser assets must remain external for output auditing',
				)
			}
			const outputOptions = config.build.rolldownOptions.output
			const outputs = Array.isArray(outputOptions) ? outputOptions : [outputOptions]
			for (const options of outputs) {
				if (options?.dir !== undefined || options?.file !== undefined) {
					throw new Error(
						'[orkestrel-output-boundary] Rolldown output directories and files cannot override the configured output',
					)
				}
			}
			state.resolve(config)
		},
		buildStart() {
			if (state.build) enforceOutputPath(state.output, expected)
		},
	}
}

/**
 * Describes the compiler scope a face resolves to, as its declaration emit and its roll-up both
 * read it.
 */
export interface ProjectScope {
	readonly lib: readonly string[]
	readonly types: readonly string[]
	readonly root: string
}

/**
 * Describes the `overrideTsconfig` a declaration roll-up hands the extractor, and every option it
 * may read.
 */
export interface ExtractorOverride {
	readonly compilerOptions: {
		readonly types: readonly string[]
		readonly lib: readonly string[]
		readonly target: string
		readonly module: string
		readonly moduleResolution: string
		readonly skipLibCheck: boolean
		readonly strict: boolean
	}
	readonly files: readonly string[]
}

/**
 * Lists the extractor exports a declaration roll-up dereferences, named as that package publishes
 * them.
 */
export interface ExtractorModule {
	readonly Extractor: { readonly invoke: (config: unknown, options: unknown) => unknown }
	readonly ExtractorConfig: { readonly prepare: (options: unknown) => unknown }
}

/**
 * Configures one published face's declaration roll-up.
 *
 * @remarks
 * `project` is the absolute path of that face's TypeScript project file. `types` overrides the
 * `types` the extractor's own program reads, and defaults to the face's resolved `types`. `entries`
 * names the library entries that roll up, and defaults to every entry the build declares; a
 * single-path entry takes its file's stem as its name. `rewrite` receives each finished roll-up and
 * returns what the face ships; a face that omits it ships the roll-up as the extractor wrote it.
 */
export interface DeclarationRollupOptions {
	readonly project: string
	readonly types?: readonly string[]
	readonly entries?: readonly string[]
	readonly rewrite?: (content: string) => string
}

/**
 * Checks whether a value is a list of strings.
 *
 * @param value - The value to check.
 * @returns True if the value is an array whose every member is a string; false otherwise.
 */
export function isStringList(value: unknown): value is readonly string[] {
	return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string')
}

/**
 * Checks whether a value exposes the extractor entry a declaration roll-up calls.
 *
 * @param value - The loaded extractor module.
 * @returns True if the value carries the `Extractor.invoke` and `ExtractorConfig.prepare` entry
 * points; false otherwise.
 *
 * @remarks
 * The guard reads each member through `Reflect.get`. A loader can hand back a module object whose
 * members are reachable only through its prototype, so an own-descriptor read misses them and
 * refuses a module that carries `Extractor.invoke` and `ExtractorConfig.prepare`.
 */
export function isExtractorModule(value: unknown): value is ExtractorModule {
	if (typeof value !== 'object' || value === null) return false
	const extractor: unknown = Reflect.get(value, 'Extractor')
	const configuration: unknown = Reflect.get(value, 'ExtractorConfig')
	if (typeof extractor !== 'function' || typeof configuration !== 'function') return false
	return (
		typeof Reflect.get(extractor, 'invoke') === 'function' &&
		typeof Reflect.get(configuration, 'prepare') === 'function'
	)
}

/**
 * Returns the standard output of the workspace TypeScript compiler run as a process.
 *
 * @param compiler - The absolute path of the compiler's JavaScript entry.
 * @param args - The compiler arguments that follow that entry.
 * @returns The compiler's standard output.
 * @throws An error carrying the compiler's own output when it fails or exits non-zero.
 */
export function readCompilerOutput(compiler: string, args: readonly string[]): string {
	const result = spawnSync(process.execPath, [compiler, ...args], {
		cwd: WORKSPACE_ROOT,
		encoding: 'utf8',
	})
	if (result.error !== undefined || result.status !== 0) {
		throw new Error(
			`[orkestrel-declaration-rollup] The declaration compiler failed:\n${result.stdout ?? ''}${result.stderr ?? ''}`,
		)
	}
	return result.stdout ?? ''
}

/**
 * Resolves the TypeScript command from its exported package manifest.
 * @param path - The module or manifest path whose installation supplies TypeScript.
 * @returns The absolute compiler command path on TypeScript 6 and 7.
 * @throws An error when the package declares no `bin.tsc` command.
 */
export function resolveCompiler(path: string): string {
	const load = createRequire(path)
	const manifest = load.resolve('typescript/package.json')
	const declared: unknown = load(manifest)
	if (typeof declared !== 'object' || declared === null || !('bin' in declared)) {
		throw new Error('The TypeScript package declares no bin.tsc command')
	}
	const bin = declared.bin
	if (typeof bin !== 'object' || bin === null || !('tsc' in bin) || typeof bin.tsc !== 'string') {
		throw new Error('The TypeScript package declares no bin.tsc command')
	}
	return resolvePath(dirname(manifest), bin.tsc)
}

/**
 * Parses a `tsc --showConfig` reading into the compiler scope a face's roll-up requires.
 *
 * @param text - The compiler's `--showConfig` output.
 * @param project - The absolute path of the project file that produced that output.
 * @returns That scope with `root` resolved against the project file, or `undefined` when the
 * project resolves no `lib`, no `types`, or no `rootDir`.
 */
export function parseProjectScope(text: string, project: string): ProjectScope | undefined {
	try {
		const parsed: unknown = JSON.parse(text)
		if (typeof parsed !== 'object' || parsed === null) return undefined
		const options: unknown = Object.getOwnPropertyDescriptor(parsed, 'compilerOptions')?.value
		if (typeof options !== 'object' || options === null) return undefined
		const lib: unknown = Object.getOwnPropertyDescriptor(options, 'lib')?.value
		const types: unknown = Object.getOwnPropertyDescriptor(options, 'types')?.value
		const root: unknown = Object.getOwnPropertyDescriptor(options, 'rootDir')?.value
		if (!isStringList(lib) || !isStringList(types) || typeof root !== 'string') return undefined
		return { lib, types, root: resolvePath(dirname(project), root) }
	} catch {
		return undefined
	}
}

/**
 * Builds the `overrideTsconfig` the extractor analyses one emitted face entry under.
 *
 * @param entry - The absolute path of the emitted declaration entry.
 * @param lib - The face's own resolved `lib`.
 * @param types - The `types` the extractor's program reads.
 * @returns That override.
 *
 * @remarks
 * The extractor runs its own bundled compiler engine, so the override carries the face's resolved
 * `lib` and `types` and nothing else the face resolved. Passing the face's full options, a `paths`
 * table, or a `typescriptCompilerFolder` leaves that engine unable to follow a symbol.
 */
export function buildExtractorOverride(
	entry: string,
	lib: readonly string[],
	types: readonly string[],
): ExtractorOverride {
	return {
		compilerOptions: {
			types,
			lib,
			target: 'ESNext',
			module: 'ESNext',
			moduleResolution: 'bundler',
			skipLibCheck: true,
			strict: true,
		},
		files: [entry],
	}
}

/**
 * Rewrites every core specifier in a roll-up to the workspace package's published name.
 *
 * @param content - The finished roll-up.
 * @returns That roll-up with each core specifier replaced.
 * @throws An error when the workspace manifest names no package.
 *
 * @remarks
 * A browser or server face reaches core through an `@src/core` alias or a relative core path, and
 * the extractor keeps either external and writes it through unchanged. Neither spelling exists in
 * the published tarball, so both become the package's own root export. A core face passes no
 * `rewrite` at all, because that face's declarations quote both spellings as documentation.
 */
export function rewriteCoreSpecifier(content: string): string {
	const name = packageManifestName(WORKSPACE_ROOT)
	if (name === undefined) {
		throw new Error('[orkestrel-declaration-rollup] The workspace manifest names no package')
	}
	return content.replaceAll(/(?:\.\.\/)+core\/index\.[jt]s/g, name).replaceAll('@src/core', name)
}

/**
 * Rewrites browser specifiers in declarations to the workspace package's browser export.
 * @param content - The finished declaration roll-up.
 * @returns The roll-up with browser aliases and relative entry paths replaced.
 * @throws Thrown when the workspace manifest names no package.
 * @example Rewrite a browser alias
 * ```ts
 * rewriteBrowserSpecifier("from '@src/browser'")
 * ```
 */
export function rewriteBrowserSpecifier(content: string): string {
	const name = packageManifestName(WORKSPACE_ROOT)
	if (name === undefined) {
		throw new Error('[orkestrel-declaration-rollup] The workspace manifest names no package')
	}
	return content
		.replaceAll(/(?:\.\.\/)+browser\/index\.[jt]s/g, `${name}/browser`)
		.replaceAll('@src/browser', `${name}/browser`)
}

/**
 * Rewrites every source environment alias in a roll-up to the built environment beside `dist/bin`.
 *
 * @param content - The finished roll-up.
 * @returns That roll-up with each `@src/<environment>` specifier replaced by
 * `../src/<environment>/index.js`.
 *
 * @remarks
 * A `src/bin` module reaches a library environment through its `@src/*` alias, and the extractor
 * keeps the alias external and writes it through unchanged. `dist/bin/<name>.d.ts` resolves the
 * environment's declarations at the relative path its `<name>.js` imports through `output.paths`.
 *
 * @example
 * ```ts
 * rewriteSourceSpecifier("from '@src/server'") // "from '../src/server/index.js'"
 * ```
 */
export function rewriteSourceSpecifier(content: string): string {
	return content.replaceAll(/@src\/([a-z][a-z0-9-]*)(?=['"])/gu, '../src/$1/index.js')
}

/**
 * Rolls each named library entry's declarations into the single file that entry ships.
 *
 * @param options - The face's roll-up options.
 * @returns The Vite plugin that performs that roll-up.
 *
 * @remarks
 * At `closeBundle`, after Vite has written every format of the face, the plugin emits the face's
 * declarations with the workspace compiler run as a process into a scratch directory made fresh
 * under the host temporary directory, hands each named entry to the extractor's own engine,
 * applies `rewrite`, and removes the scratch directory. Each roll-up takes its entry's name, so
 * an `index.ts` face ships `index.d.ts` and a `reporter` entry ships `reporter.d.ts`. An empty
 * `entries` list rolls up nothing. Keeping the
 * scratch outside the face's own output means its unconditional removal can never take a sibling
 * the face already published, such as its own `declarations` folder. The extractor is a publishing
 * workspace's development dependency, so this vendored leaf defers loading it to that hook: a
 * workspace that publishes no library installs no extractor, never reaches the hook, and never
 * resolves the package at build or at check.
 */
export function declarationRollup(options: DeclarationRollupOptions): Plugin {
	const state = new BuildState()
	return {
		name: 'orkestrel-declaration-rollup',
		configResolved(config) {
			state.resolve(config)
		},
		closeBundle() {
			if (!state.build) return
			const named = options.entries ?? Object.keys(state.entries)
			const declarations = named.map((name) => {
				const source = state.entries[name] ?? ''
				return { name, source, declaration: source.replace(/\.tsx?$/, '.d.ts') }
			})
			if (
				(options.entries === undefined && declarations.length === 0) ||
				declarations.some(({ source, declaration }) => declaration === source)
			) {
				throw new Error(
					'[orkestrel-declaration-rollup] The face must build each named TypeScript library entry',
				)
			}
			if (declarations.length === 0) return
			const load = createRequire(import.meta.url)
			const compiler = resolveCompiler(import.meta.url)
			const scope = parseProjectScope(
				readCompilerOutput(compiler, ['--showConfig', '-p', options.project]),
				options.project,
			)
			if (scope === undefined) {
				throw new Error(
					'[orkestrel-declaration-rollup] The face project must resolve its lib, types, and root',
				)
			}
			const scratch = mkdtempSync(join(tmpdir(), 'orkestrel-declarations-'))
			try {
				readCompilerOutput(compiler, [
					'-p',
					options.project,
					'--declaration',
					'--emitDeclarationOnly',
					'--noEmit',
					'false',
					'--outDir',
					scratch,
				])
				// A literal `import()` of the extractor reddens `tsc` in a workspace that does not
				// install it, so the literal `createRequire` call is the form that clears the
				// typecheck in an app-only workspace.
				const loaded: unknown = load('@microsoft/api-extractor')
				if (!isExtractorModule(loaded)) {
					throw new Error(
						'[orkestrel-declaration-rollup] The declaration extractor exposes no entry point',
					)
				}
				for (const { name, declaration } of declarations) {
					const entry = resolvePath(scratch, relative(scope.root, declaration))
					const rollup = resolvePath(state.output, `${name}.d.ts`)
					const prepared: unknown = loaded.ExtractorConfig.prepare({
						configObject: {
							projectFolder: WORKSPACE_ROOT,
							mainEntryPointFilePath: entry,
							bundledPackages: [],
							compiler: {
								overrideTsconfig: buildExtractorOverride(
									entry,
									scope.lib,
									options.types ?? scope.types,
								),
							},
							apiReport: { enabled: false },
							docModel: { enabled: false },
							tsdocMetadata: { enabled: false },
							dtsRollup: { enabled: true, untrimmedFilePath: rollup },
							messages: {
								compilerMessageReporting: { default: { logLevel: 'none' } },
								extractorMessageReporting: { default: { logLevel: 'none' } },
								tsdocMessageReporting: { default: { logLevel: 'none' } },
							},
						},
						configObjectFullPath: resolvePath(WORKSPACE_ROOT, 'api-extractor.json'),
						packageJsonFullPath: resolvePath(WORKSPACE_ROOT, 'package.json'),
					})
					const outcome: unknown = loaded.Extractor.invoke(prepared, {
						localBuild: true,
						showVerboseMessages: false,
						showDiagnostics: false,
					})
					const succeeded: unknown =
						typeof outcome === 'object' && outcome !== null
							? Reflect.get(outcome, 'succeeded')
							: undefined
					if (succeeded !== true) {
						throw new Error(
							`[orkestrel-declaration-rollup] The declaration roll-up of ${name} failed`,
						)
					}
					if (options.rewrite !== undefined) {
						writeFileSync(rollup, options.rewrite(readFileSync(rollup, 'utf8')), 'utf8')
					}
				}
			} finally {
				rmSync(scratch, { recursive: true, force: true })
			}
		},
	}
}

export function decodeAssetSource(source: string): string | undefined {
	try {
		return decodeURI(source)
	} catch {
		return undefined
	}
}

export async function environmentAssetSources(
	code: string,
	id: string,
	emitted = false,
): Promise<readonly string[]> {
	const [path] = id.split('?')
	if (
		path === undefined ||
		(!/\.[cm]?[jt]sx?$/.test(path) && !/[?&]html-proxy(?:[=&]|$)/.test(id))
	) {
		return []
	}
	const sources: string[] = []
	const transformed = await transformWithOxc(code, path)
	const visitor = new Visitor({
		ImportExpression(node) {
			if (emitted) return
			const specifier = node.source
			const value =
				specifier.type === 'Literal' && typeof specifier.value === 'string'
					? specifier.value
					: specifier.type === 'TemplateLiteral' && specifier.expressions.length === 0
						? specifier.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join('')
						: undefined
			// A computed specifier names no module to inspect statically.
			if (value === undefined) return
			const decoded = decodeAssetSource(value)
			if (decoded === undefined) {
				throw new Error('[orkestrel-environment-boundary] Module URLs must use valid URI encoding')
			}
			sources.push(decoded)
		},
		NewExpression(node) {
			if (emitted) return
			const [source, base] = node.arguments
			if (
				node.callee.type !== 'Identifier' ||
				node.callee.name !== 'URL' ||
				base?.type !== 'MemberExpression' ||
				base.object.type !== 'MetaProperty' ||
				base.object.meta.name !== 'import' ||
				base.object.property.name !== 'meta' ||
				base.property.type !== 'Identifier' ||
				base.property.name !== 'url'
			) {
				return
			}
			const parts =
				source?.type === 'Literal' && typeof source.value === 'string'
					? [source.value]
					: source?.type === 'TemplateLiteral'
						? source.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw)
						: undefined
			if (parts === undefined) {
				throw new Error('[orkestrel-environment-boundary] Asset URLs must use static string values')
			}
			const decodedParts = parts.map((part) => decodeAssetSource(part))
			if (decodedParts.includes(undefined)) {
				throw new Error('[orkestrel-environment-boundary] Asset URLs must use valid URI encoding')
			}
			if (source?.type === 'TemplateLiteral' && source.expressions.length > 0) {
				throw new Error('[orkestrel-environment-boundary] Asset URLs must use static string values')
			}
			const value = decodedParts.join('__orkestrel__')
			if (
				value.startsWith('.') ||
				value.startsWith('/') ||
				/^file:/i.test(value) ||
				/^[A-Za-z]:[\\/]/.test(value)
			) {
				sources.push(value)
			}
		},
	})
	visitor.visit(parseSync(path, transformed.code).program)
	return sources
}

export function environmentBoundary(
	owner:
		| 'src/core'
		| 'src/browser'
		| 'src/server'
		| 'src/vue'
		| 'app/core'
		| 'app/browser'
		| 'app/server'
		| 'app/vue',
): Plugin {
	const state = new BuildState()
	return {
		name: 'orkestrel-environment-boundary',
		enforce: 'pre',
		configResolved(config) {
			state.resolve(config)
		},
		async resolveId(source, importer) {
			if (importer === undefined || !isWorkspaceBoundaryModule(importer)) return null
			if (isBoundaryExemptModule(source)) return null
			const normalizedSource = source.replaceAll('\\', '/')
			const sourceError = environmentSourceError(owner, normalizedSource)
			if (sourceError !== undefined) this.error(sourceError)
			const importerPath = workspacePath(importer)
			const physicalImporter = physicalPath(importer)
			const importerPackageRoot = state.locate(physicalImporter)
			if (importerPath === undefined && importerPackageRoot === undefined) return null
			const [layer, environment] = importerPath?.split('/') ?? []
			if (
				importerPackageRoot === undefined &&
				((layer !== 'app' && layer !== 'src') ||
					(environment !== 'core' &&
						environment !== 'browser' &&
						environment !== 'server' &&
						environment !== 'vue'))
			) {
				return null
			}
			const pathLike =
				normalizedSource.startsWith('.') ||
				normalizedSource.startsWith('/') ||
				/^file:/i.test(normalizedSource) ||
				/^[A-Za-z]:[\\/]/.test(normalizedSource)
			const fallbackSource =
				normalizedSource.startsWith('.') ||
				normalizedSource.startsWith('/') ||
				/^file:/i.test(normalizedSource)
					? sourceFallback(physicalImporter, normalizedSource)
					: ''
			const resolution = await this.resolve(source, importer, { skipSelf: true })
			const [resolvedId] = resolution?.id.split('?') ?? []
			const physicalResolution = resolvedId === undefined ? undefined : physicalPath(resolvedId)
			if (
				importerPackageRoot !== undefined &&
				(pathLike || normalizedSource.startsWith('#')) &&
				physicalResolution !== undefined &&
				!containedPath(importerPackageRoot, physicalResolution)
			) {
				if (normalizedSource.startsWith('#')) {
					const mappedPackageRoot =
						workspacePath(physicalResolution) === undefined
							? packageRootForResolved(physicalResolution)
							: undefined
					if (mappedPackageRoot === undefined) {
						return this.error(
							'Dependency package imports must resolve inside an exact physical package root',
						)
					}
					state.trust(mappedPackageRoot)
				} else {
					this.error('Dependency modules cannot import files outside their physical package root')
				}
			}
			if (
				!pathLike &&
				!normalizedSource.startsWith('#') &&
				physicalResolution !== undefined &&
				workspacePath(physicalResolution) === undefined
			) {
				const packageName = packageNameOf(normalizedSource)
				const packageRoot =
					packageName === undefined ? undefined : packageRootOf(packageName, physicalResolution)
				if (packageRoot === undefined || !containedPath(packageRoot, physicalResolution)) {
					return this.error('Resolved dependencies must remain inside their physical package root')
				}
				state.trust(packageRoot)
			}
			const resolvedSource = workspacePath(resolution?.id ?? fallbackSource)
			if (pathLike && resolvedSource === undefined && importerPackageRoot === undefined) {
				this.error('Environment modules cannot import files outside the workspace')
			}
			const pathError =
				resolvedSource === undefined
					? undefined
					: environmentPathError(`${layer}/${environment}`, resolvedSource)
			if (pathError !== undefined) this.error(pathError)
			return null
		},
		async load(id) {
			if (!isWorkspaceBoundaryModule(id)) return null
			const physicalImporter = physicalPath(id)
			const trustedPackageRoot = state.locate(physicalImporter)
			const inferredPackageRoot =
				trustedPackageRoot === undefined ? packageRootForResolved(physicalImporter) : undefined
			const packageRoot =
				trustedPackageRoot ??
				(inferredPackageRoot !== undefined && isPackageBoundary(inferredPackageRoot)
					? inferredPackageRoot
					: undefined)
			if (packageRoot === undefined || !/\.[cm]?[jt]sx?$/.test(physicalImporter)) {
				return null
			}
			const code = readBoundedFile(physicalImporter, ENVIRONMENT_MODULE_BYTES)
			if (code === undefined) {
				return this.error('Dependency module source must be a bounded regular file')
			}
			for (const source of await environmentAssetSources(code, id)) {
				const normalizedSource = source.replaceAll('\\', '/')
				const sourceError = environmentSourceError(owner, normalizedSource)
				if (sourceError !== undefined) this.error(sourceError)
				const sourcePathError = environmentPathError(owner, normalizedSource)
				if (sourcePathError !== undefined) this.error(sourcePathError)
				const pathLike =
					normalizedSource.startsWith('.') ||
					normalizedSource.startsWith('/') ||
					/^file:/i.test(normalizedSource) ||
					/^[A-Za-z]:[\\/]/.test(normalizedSource)
				if (
					pathLike &&
					!containedPath(
						packageRoot,
						physicalPath(sourceFallback(physicalImporter, normalizedSource)),
					)
				) {
					this.error('Dependency modules cannot import files outside their physical package root')
				}
			}
			return null
		},
		async generateBundle(_options, bundle) {
			for (const output of Object.values(bundle)) {
				if (output.type === 'chunk') {
					for (const source of await environmentAssetSources(
						output.code,
						output.fileName.endsWith('.js') ? output.fileName : `${output.fileName}.js`,
						true,
					)) {
						const normalizedSource = source.replaceAll('\\', '/')
						const sourceError = environmentSourceError(owner, normalizedSource)
						if (sourceError !== undefined) this.error(sourceError)
					}
					continue
				}
				for (const original of output.originalFileNames) {
					const physical = physicalPath(
						isAbsolute(original) ? original : resolvePath(state.root, original),
					)
					if (isBoundaryExemptModule(original) || isBoundaryExemptModule(physical)) continue
					const target = workspacePath(physical)
					if (target === undefined) {
						if (state.locate(physical) === undefined) {
							this.error('Environment modules cannot import files outside the workspace')
						}
						continue
					}
					const pathError = environmentPathError(owner, target)
					if (pathError !== undefined) this.error(pathError)
				}
			}
		},
		buildEnd(error) {
			if (error !== undefined) return
			for (const id of this.getModuleIds()) {
				if (!isWorkspaceBoundaryModule(id)) continue
				const target = workspacePath(id)
				if (target === undefined) {
					if (isOutsideWorkspacePath(id) && state.locate(physicalPath(id)) === undefined) {
						this.error('Environment modules cannot import files outside the workspace')
					}
					continue
				}
				const pathError = environmentPathError(owner, target)
				if (pathError !== undefined) this.error(pathError)
			}
		},
		transform: {
			order: 'pre',
			async handler(code, id) {
				if (!isWorkspaceBoundaryModule(id)) return null
				const target = workspacePath(id)
				const physicalImporter = physicalPath(id)
				const importerPackageRoot = state.locate(physicalImporter)
				if (target === undefined) {
					if (isOutsideWorkspacePath(id) && importerPackageRoot === undefined) {
						this.error('Environment modules cannot import files outside the workspace')
					}
				} else {
					const pathError = environmentPathError(owner, target)
					if (pathError !== undefined) this.error(pathError)
				}
				const environmentModule =
					target !== undefined && /^(?:app|src)\/(?:core|browser|server|vue)\//.test(target)
				if (!environmentModule && importerPackageRoot === undefined) return null
				for (const source of await environmentAssetSources(code, id)) {
					const normalizedSource = source.replaceAll('\\', '/')
					const sourceError = environmentSourceError(owner, normalizedSource)
					if (sourceError !== undefined) this.error(sourceError)
					const [sourcePath] = normalizedSource.split(/[?#]/)
					if (sourcePath !== undefined && isBuiltin(sourcePath)) continue
					const resolution = await this.resolve(normalizedSource, id, { skipSelf: true })
					const fallbackSource = sourceFallback(physicalImporter, normalizedSource)
					const physicalSource = physicalPath(resolution?.id ?? fallbackSource)
					if (importerPackageRoot !== undefined) {
						const pathLike =
							normalizedSource.startsWith('.') ||
							normalizedSource.startsWith('/') ||
							/^file:/i.test(normalizedSource) ||
							/^[A-Za-z]:[\\/]/.test(normalizedSource)
						if (pathLike && !containedPath(importerPackageRoot, physicalSource)) {
							this.error(
								'Dependency modules cannot import files outside their physical package root',
							)
						}
						if (!pathLike && !containedPath(importerPackageRoot, physicalSource)) {
							const packageName = packageNameOf(normalizedSource)
							const packageRoot = normalizedSource.startsWith('#')
								? workspacePath(physicalSource) === undefined
									? packageRootForResolved(physicalSource)
									: undefined
								: packageName === undefined
									? undefined
									: packageRootOf(packageName, physicalSource)
							if (packageRoot === undefined || !containedPath(packageRoot, physicalSource)) {
								return this.error(
									'Resolved dependencies must remain inside their physical package root',
								)
							}
							state.trust(packageRoot)
						}
						continue
					}
					const resolvedSource = workspacePath(physicalSource)
					if (resolvedSource === undefined) {
						return this.error('Environment modules cannot import files outside the workspace')
					}
					const assetError = environmentPathError(owner, resolvedSource)
					if (assetError !== undefined) this.error(assetError)
				}
				return null
			},
		},
	}
}
