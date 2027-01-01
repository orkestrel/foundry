import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { POLICY_BANNED_TERMS, POLICY_JUDGED_TERMS } from '../configs/policy.js'
import {
	BRIDGE_POLICY_CONTROLS,
	CAMPAIGN_POLICY_CONTROLS,
	CONTRACT_POLICY_CONTROLS,
	createPolicyScratch,
	createPolicyCatalog,
	createPolicyRuleMap,
	createPolicySurfaceFixture,
	createPolicySurfaceGuide,
	describeSurfaceCollision,
	writePolicySurfaceHost,
	createSkillMetadata,
	DIST_POLICY_CONTROLS,
	DIST_POLICY_MESSAGE,
	inspectPolicyCaps,
	inspectPolicyControl,
	inspectPolicyDirectives,
	inspectPolicyDist,
	inspectPolicyFilenamePaths,
	inspectPolicyMirrorPaths,
	inspectPolicyMirrors,
	inspectPolicyPortability,
	inspectPolicyProse,
	inspectPolicyShellPaths,
	inspectPolicySettings,
	inspectPolicyShells,
	inspectPolicyText,
	inspectPolicyCoverage,
	inspectPolicyWorkspace,
	inspectSkillFamily,
	inspectSkillBridges,
	isPolicyFile,
	isPolicyMirror,
	isPolicyStray,
	matchesSkillTrigger,
	parsePolicyProseExclusions,
	parseSkillFrontmatter,
	POLICY_CATALOG_FILE,
	POLICY_CAPS,
	POLICY_MAX_BULLET_LENGTH,
	POLICY_PROSE_PROTECTED,
	POLICY_RULE_ROOT,
	POLICY_SURFACE_HOST,
	POLICY_SURFACE_CATALOG,
	POLICY_CONTROLS,
	SETUP_POLICY_CONTROLS,
	INFRASTRUCTURE_POLICY_CONTROLS,
	POLICY_INFRASTRUCTURE_MESSAGE,
	POLICY_MIRROR_PATTERN,
	POLICY_SUPPRESSION_DIRECTIVE,
	POLICY_TERM_FILE,
	POLICY_TERM_HEADING,
	PERMISSION_POLICY_CONTROLS,
	PERMISSION_POLICY_DENY,
	POLICY_SETTINGS_FILE,
	PORTABILITY_POLICY_CONTROLS,
	PROSE_POLICY_CONTROLS,
	PROSE_POLICY_MANIFEST,
	readPolicyCatalog,
	readPolicyGuide,
	readPolicyPackage,
	readPolicyPaths,
	readPolicyProse,
	readPolicyProseExclusions,
	renderPolicySettings,
	readPolicyTerms,
	readSkillFamily,
	RULES_POLICY_CONTROLS,
	SKILL_BRIDGE_ROOT,
	SKILL_FAMILY_ROOT,
	SKILL_POLICY_APOSTROPHE,
	SKILL_POLICY_BACKTICKED,
	SKILL_POLICY_CONTROLS,
	SKILL_POLICY_EXCLUSION,
	SKILL_POLICY_FENCED,
	SKILL_POLICY_FOLDED,
	SKILL_POLICY_PARAGRAPHS,
	SKILL_POLICY_TEXT,
	stemToPolicyCandidates,
	TEXT_POLICY_CONTROLS,
	testToPolicyStem,
} from './setupPolicy.js'

describe('root setup mirror controls', () => {
	it.for(SETUP_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			expect(
				inspectPolicyControl(control).filter((violation) => violation.rule === 'mirror'),
			).toEqual(control.violations)
		},
	)
})

describe('tests-tree placement controls', () => {
	it.for(INFRASTRUCTURE_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			expect(
				inspectPolicyControl(control).filter((violation) => violation.rule === 'mirror'),
			).toEqual(control.violations)
		},
	)
})

describe('campaign test-name controls', () => {
	it.for(CAMPAIGN_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			expect(
				inspectPolicyControl(control).filter((violation) => violation.rule === 'mirror'),
			).toEqual(control.violations)
		},
	)
})

describe('interface contract controls', () => {
	it.for(CONTRACT_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			expect(
				inspectPolicyControl(control).filter((violation) => violation.rule === 'contract'),
			).toEqual(control.violations)
		},
	)
})

describe('surface policy controls', () => {
	it('accepts a quoted relative barrel target containing a space', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write('src/core/index.ts', 'export * from "./shared helpers.js"\n')
			scratch.write('src/core/shared helpers.ts', 'export function readShared() {}\n')
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: 'src/core/shared helpers.ts',
					line: 1,
					message: describeSurfaceCollision('readShared', 'other'),
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('ignores a target catalog row the installed scaffold does not stage', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write(POLICY_CATALOG_FILE, createPolicyCatalog(['other', 'sample', 'uncovered']))
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([])
		} finally {
			scratch.destroy()
		}
	})

	it('refuses a staged catalog row absent from the installed guides', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write(
				`${POLICY_SURFACE_HOST}/${POLICY_SURFACE_CATALOG}`,
				createPolicyCatalog(['other', 'sample', 'uncovered']),
			)
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: `${POLICY_SURFACE_HOST}/guides/uncovered.md`,
					message: 'surface evidence missing: catalog package uncovered has no hosted guide',
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('reads a scaffold checkout instead of an installed scaffold copy', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write('package.json', '{"name":"@orkestrel/scaffold"}\n')
			scratch.write(POLICY_CATALOG_FILE, createPolicyCatalog(['scaffold', 'other']))
			scratch.write('guides/scaffold.md', createPolicySurfaceGuide([]))
			scratch.write('guides/other.md', createPolicySurfaceGuide(['readCheckout']))
			scratch.write('src/core/index.ts', "export * from './helpers.js'\n")
			scratch.write('src/core/helpers.ts', 'export function readCheckout() {}\n')
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: 'src/core/helpers.ts',
					line: 1,
					message: describeSurfaceCollision('readCheckout', 'other'),
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('rejects a planted barrel name owned by another hosted guide', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write('src/core/index.ts', "export * from './helpers.js'\n")
			scratch.write(
				'src/core/helpers.ts',
				'/** Reads the shared value. */\nexport function readShared() {}\n',
			)
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: 'src/core/helpers.ts',
					line: 2,
					message: describeSurfaceCollision('readShared', 'other'),
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('rejects a setup export even when its own hosted guide claims it', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write(
				`${POLICY_SURFACE_HOST}/guides/sample.md`,
				createPolicySurfaceGuide(['readShared']),
			)
			scratch.write('tests/setupServer.ts', 'export function readShared() {}\n')
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: 'tests/setupServer.ts',
					line: 1,
					message: describeSurfaceCollision('readShared', 'other'),
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('grandfathers a barrel name only through its own hosted guide', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write('guides/sample.md', createPolicySurfaceGuide(['readShared']))
			scratch.write('src/core/index.ts', "export * from './helpers.js'\n")
			scratch.write('src/core/helpers.ts', 'export function readShared() {}\n')
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: 'src/core/helpers.ts',
					line: 1,
					message: describeSurfaceCollision('readShared', 'other'),
				},
			])
			scratch.write(
				`${POLICY_SURFACE_HOST}/guides/sample.md`,
				createPolicySurfaceGuide(['readShared']),
			)
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([])
		} finally {
			scratch.destroy()
		}
	})

	it('excludes vendored setup exports while inspecting target setup exports', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write('tests/setupPolicy.ts', 'export function readShared() {}\n')
			scratch.write('tests/setupServer.ts', 'export function readShared() {}\n')
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: 'tests/setupServer.ts',
					line: 1,
					message: describeSurfaceCollision('readShared', 'other'),
				},
			])
			rmSync(join(scratch.path, 'tests/setupServer.ts'), { recursive: true, force: true })
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([])
		} finally {
			scratch.destroy()
		}
	})

	it('excludes the distribution harness in an adopter while reporting target-owned collisions', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write('tests/setupDistribution.ts', 'export function readShared() {}\n')
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([])
			scratch.write('tests/setupGlobal.ts', 'export function readShared() {}\n')
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'mirror',
					path: 'tests/setupGlobal.ts',
					message:
						'exporting setup module requires its sibling proof or an import from tests/setup.test.ts',
				},
				{
					rule: 'surface',
					path: 'tests/setupGlobal.ts',
					line: 1,
					message: describeSurfaceCollision('readShared', 'other'),
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('refuses a barrel statement outside the relative star-export population', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write(
				'src/core/index.ts',
				"// Incomplete barrel\nexport { readShared } from './helpers.js'\n",
			)
			scratch.write('src/core/helpers.ts', 'export function readShared() {}\n')
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: 'src/core/index.ts',
					line: 2,
					message:
						'surface population incomplete: barrel requires a relative .js star export on one line',
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('refuses missing hosted evidence and incomplete checkout guide coverage', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			rmSync(join(scratch.path, POLICY_SURFACE_HOST), { recursive: true, force: true })
			scratch.write(POLICY_CATALOG_FILE, createPolicyCatalog(['other', 'sample']))
			scratch.write('guides/sample.md', createPolicySurfaceGuide([]))
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: 'guides/other.md',
					message: 'surface evidence missing: catalog package other has no hosted guide',
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('reads the scaffold checkout guides when no installed host exists', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			rmSync(join(scratch.path, POLICY_SURFACE_HOST), { recursive: true, force: true })
			scratch.write('package.json', '{"name":"@orkestrel/scaffold"}\n')
			scratch.write(POLICY_CATALOG_FILE, createPolicyCatalog(['other', 'scaffold']))
			scratch.write('guides/scaffold.md', createPolicySurfaceGuide([]))
			scratch.write('guides/other.md', createPolicySurfaceGuide(['readShared']))
			scratch.write('src/core/index.ts', "export * from './helpers.js'\n")
			scratch.write('src/core/helpers.ts', 'export function readShared() {}\n')
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: 'src/core/helpers.ts',
					line: 1,
					message: describeSurfaceCollision('readShared', 'other'),
				},
			])
			scratch.write('guides/scaffold.md', createPolicySurfaceGuide(['readShared']))
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([])
		} finally {
			scratch.destroy()
		}
	})

	it('orders surface diagnostics by normalized path, line, name, and owner', () => {
		const scratch = createPolicySurfaceFixture()
		try {
			scratch.write(
				`${POLICY_SURFACE_HOST}/${POLICY_SURFACE_CATALOG}`,
				createPolicyCatalog(['zebra', 'other', 'sample']),
			)
			scratch.write(
				`${POLICY_SURFACE_HOST}/guides/zebra.md`,
				createPolicySurfaceGuide(['readShared']),
			)
			scratch.write(
				`${POLICY_SURFACE_HOST}/guides/other.md`,
				createPolicySurfaceGuide(['readLater', 'readShared']),
			)
			scratch.write(
				'tests/setupServer.ts',
				'export function readLater() {}\r\nexport function readShared() {}\r\n',
			)
			scratch.write(
				'src/core/index.ts',
				"export * from './helpers.js'\nexport * from './helpers.js'\n",
			)
			scratch.write('src/core/helpers.ts', 'export function readShared() {}\n')
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'surface',
					path: 'src/core/helpers.ts',
					line: 1,
					message: describeSurfaceCollision('readShared', 'other'),
				},
				{
					rule: 'surface',
					path: 'src/core/helpers.ts',
					line: 1,
					message: describeSurfaceCollision('readShared', 'zebra'),
				},
				{
					rule: 'surface',
					path: 'tests/setupServer.ts',
					line: 1,
					message: describeSurfaceCollision('readLater', 'other'),
				},
				{
					rule: 'surface',
					path: 'tests/setupServer.ts',
					line: 2,
					message: describeSurfaceCollision('readShared', 'other'),
				},
				{
					rule: 'surface',
					path: 'tests/setupServer.ts',
					line: 2,
					message: describeSurfaceCollision('readShared', 'zebra'),
				},
			])
		} finally {
			scratch.destroy()
		}
	})
})

describe('policy scratch', () => {
	it('contains every write within its root', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-containment-' })
		try {
			expect(() => scratch.write('inside/fixture.ts', '')).not.toThrow()
			expect(() => scratch.write('../escape', '')).toThrow(
				'Scratch target must stay within its root',
			)
		} finally {
			scratch.destroy()
		}
	})
})

describe('fleet policy register', () => {
	it('accepts matching mirrors across arbitrary axes and environments', () => {
		const tests = [
			'tests/src/worker/Worker.test.ts',
			'tests/app/browser/routes.test.ts',
			'tests/app/edge/deep/integration.test.ts',
		]
		const modules = new Set(['src/worker/Worker.ts', 'app/browser/routes.ts'])
		expect(inspectPolicyMirrorPaths(tests, modules)).toEqual([])
	})

	// A study test names a package-level subject, so it sits beside no module it mirrors. The mirrored
	// population is `tests/{app,src}`, and the root `studies` directory holds adapters outside it.
	it('leaves study tests and the root studies directory outside the mirrored population', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-studies-' })
		try {
			scratch.write('studies/adapter.ts', 'export {}\n')
			scratch.write('tests/studies/adapter.test.ts', '')
			expect(inspectPolicyMirrors(scratch.path)).toEqual([])
			// The control: a mirrored test with no module reports through the same sweep.
			scratch.write('tests/src/worker/Worker.test.ts', '')
			expect(inspectPolicyMirrors(scratch.path).map((violation) => violation.path)).toEqual([
				'tests/src/worker/Worker.test.ts',
			])
		} finally {
			scratch.destroy()
		}
	})

	it('derives mirror candidates in module resolution order', () => {
		const stem = testToPolicyStem('tests/app/core/setupBrowser.test.ts')
		expect(stem).toBe('app/core/setupBrowser')
		expect(stemToPolicyCandidates('app/core/setupBrowser')).toEqual([
			'app/core/setupBrowser.cts',
			'app/core/setupBrowser.mts',
			'app/core/setupBrowser.ts',
			'app/core/setupBrowser.tsx',
			'app/core/setupBrowser.vue',
			'app/core/setupBrowser.scss',
			'app/core/setupBrowser.css',
			'app/core/_setupBrowser.scss',
			'app/core/_setupBrowser.css',
			'tests/app/core/setupBrowser.ts',
		])
		expect(testToPolicyStem('tests/app/core/integration.test.ts')).toBeUndefined()
	})
})

describe('policy population controls', () => {
	it('accepts a Vue module mirror', () => {
		expect(
			inspectPolicyControl({
				label: 'accepts a Vue module mirror',
				membership: 'registered module extensions with an exact test stem',
				rule: 'mirror',
				files: [
					{ path: 'app/browser/Widget.vue', content: '<template></template>\n' },
					{ path: 'tests/app/browser/Widget.test.ts', content: '' },
				],
			}),
		).toEqual([])
	})

	it('accepts a TSX module mirror', () => {
		expect(
			inspectPolicyControl({
				label: 'accepts a TSX module mirror',
				membership: 'registered module extensions with an exact test stem',
				rule: 'mirror',
				files: [
					{ path: 'app/browser/Widget.tsx', content: '' },
					{ path: 'tests/app/browser/Widget.test.ts', content: '' },
				],
			}),
		).toEqual([])
	})

	it('accepts an MTS module mirror', () => {
		expect(
			inspectPolicyControl({
				label: 'accepts an MTS module mirror',
				membership: 'registered module extensions with an exact test stem',
				rule: 'mirror',
				files: [
					{ path: 'app/browser/Widget.mts', content: '' },
					{ path: 'tests/app/browser/Widget.test.ts', content: '' },
				],
			}),
		).toEqual([])
	})

	it('accepts a CTS module mirror', () => {
		expect(
			inspectPolicyControl({
				label: 'accepts a CTS module mirror',
				membership: 'registered module extensions with an exact test stem',
				rule: 'mirror',
				files: [
					{ path: 'app/browser/Widget.cts', content: '' },
					{ path: 'tests/app/browser/Widget.test.ts', content: '' },
				],
			}),
		).toEqual([])
	})

	it('accepts a Sass partial module mirror', () => {
		expect(
			inspectPolicyControl({
				label: 'accepts a Sass partial module mirror',
				membership: 'registered partial extensions with an exact underscore-free test stem',
				rule: 'mirror',
				files: [
					{ path: 'app/browser/styles/_tokens.scss', content: '' },
					{ path: 'tests/app/browser/styles/tokens.test.ts', content: '' },
				],
			}),
		).toEqual([])
	})

	it('refuses a nested setup module even where a test stem mirrors it', () => {
		expect(
			inspectPolicyControl({
				label: 'refuses a nested setup module even where a test stem mirrors it',
				membership: 'tests-axis setup modules outside the root setup modules',
				rule: 'mirror',
				files: [
					{ path: 'tests/app/core/setup.ts', content: '' },
					{ path: 'tests/app/core/setup.test.ts', content: '' },
				],
			}),
		).toEqual([
			{ rule: 'mirror', path: 'tests/app/core/setup.ts', message: POLICY_INFRASTRUCTURE_MESSAGE },
		])
	})

	it('excludes documentation from the suppression population', () => {
		expect(
			inspectPolicyControl({
				label: 'excludes documentation from the suppression population',
				membership: 'files outside source, test, config, and script code',
				rule: 'suppression',
				files: [
					// The manifest names the package this guide belongs to, so the prose sweep reads it
					// as the workspace's own guide rather than as a top-level guide no evidence accounts
					// for.
					{ path: 'package.json', content: PROSE_POLICY_MANIFEST },
					{
						path: 'guides/sample.md',
						content: `<!-- ${POLICY_SUPPRESSION_DIRECTIVE} -->\n`,
					},
				],
			}),
		).toEqual([])
	})
})

describe('instrument negative controls', () => {
	it.for(POLICY_CONTROLS)('passes the control that $label [membership: $membership]', (control) => {
		const violations = inspectPolicyControl(control)
		expect(violations.some((violation) => violation.rule === control.rule)).toBe(true)
	})
})

describe('skill family policy', () => {
	// The family is read from the workspace it runs in, so a membership literal would
	// bind this file to one workspace. The relationship binds in every workspace: a
	// direct `node:fs` read of the canonical root is a second mechanism that reports
	// the same directories, and reports none where the root is absent.
	//
	// The root is spelled here as literal segments rather than read from
	// `SKILL_FAMILY_ROOT`, and that literal is what makes this read a second
	// mechanism. Both sides reading the constant would move together when it drifts,
	// so the case would stay green for every value the constant ever holds. Against
	// the literal, a drifted constant desyncs the sides and reddens this case in a
	// workspace that has the tree, while a workspace without one still passes on
	// both readings being empty.
	it('discovers exactly the directories the canonical skill root holds', () => {
		const root = join(process.cwd(), '.agents', 'skills')
		const held = existsSync(root)
			? readdirSync(root, { withFileTypes: true })
					.filter((entry) => entry.isDirectory())
					.map((entry) => entry.name)
					.sort()
			: []
		const family = readSkillFamily(process.cwd())
		expect(family.length > 0).toBe(held.length > 0)
		expect([...family]).toEqual(held)
	})

	it('requires every discovered skill file, metadata token, and reference', () => {
		expect(inspectSkillFamily(process.cwd())).toEqual([])
	})

	it('parses a folded description containing a colon as exactly the name and description keys', () => {
		const skill = SKILL_POLICY_FOLDED.files.find((file) => file.path.endsWith('/SKILL.md'))
		const frontmatter = parseSkillFrontmatter(skill?.content ?? '')
		expect(frontmatter?.keys).toEqual(['name', 'description'])
		expect(frontmatter?.name).toBe('sample')
		expect(frontmatter?.description).toBe('Use this skill when a continuation contains: a colon.')
	})

	it.for(SKILL_POLICY_CONTROLS.filter((candidate) => candidate.violations !== undefined))(
		'passes the control that $label [membership: $membership] with its listed violations',
		(control) => {
			expect(inspectPolicyControl(control)).toEqual(control.violations)
		},
	)

	it.for(SKILL_POLICY_CONTROLS.filter((candidate) => candidate.violations === undefined))(
		'passes the control that $label [membership: $membership] with one violation of its rule',
		(control) => {
			const violations = inspectPolicyControl(control)
			expect(violations).toHaveLength(1)
			expect(violations[0]?.rule).toBe(control.rule)
			expect(control.line === undefined || violations[0]?.line === control.line).toBe(true)
			expect(control.message === undefined || violations[0]?.message === control.message).toBe(true)
		},
	)

	it('accepts escaped apostrophes in agents/openai.yaml values [membership: immediate directories beneath .agents/skills]', () => {
		expect(inspectPolicyControl(SKILL_POLICY_APOSTROPHE)).toEqual([])
	})

	it('accepts a folded description containing a colon [membership: folded description scalars in discovered skill frontmatter]', () => {
		expect(inspectPolicyControl(SKILL_POLICY_FOLDED)).toEqual([])
	})

	it('accepts a backticked TODO in skill prose [membership: TODO occurrences inside matched inline backtick spans in discovered skill documents]', () => {
		expect(inspectPolicyControl(SKILL_POLICY_BACKTICKED)).toEqual([])
	})

	it('accepts a TODO in a three-space-indented fenced skill example [membership: TODO occurrences inside fenced code blocks indented no more than three spaces in discovered skill documents]', () => {
		expect(inspectPolicyControl(SKILL_POLICY_FENCED)).toEqual([])
	})

	it('parses a folded description containing more than one paragraph', () => {
		const skill = SKILL_POLICY_PARAGRAPHS.files.find((file) => file.path.endsWith('/SKILL.md'))
		const frontmatter = parseSkillFrontmatter(skill?.content ?? '')
		expect(frontmatter?.keys).toEqual(['name', 'description'])
		expect(frontmatter?.description).toBe(
			'First paragraph.\nUse `--app` when a policy fixture needs it.',
		)
		expect(matchesSkillTrigger(frontmatter?.description ?? '')).toBe(true)
		expect(inspectPolicyControl(SKILL_POLICY_PARAGRAPHS)).toEqual([])
	})

	it('excludes .claude/skills from the skill family [membership: directories outside .agents/skills]', () => {
		expect(inspectPolicyControl(SKILL_POLICY_EXCLUSION)).toEqual([])
	})
})

describe('skill bridge policy', () => {
	it('matches every real provider bridge to its canonical skill', () => {
		expect(inspectSkillBridges(process.cwd())).toEqual([])
	})

	it.for(BRIDGE_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			const violations = inspectPolicyControl(control)
			expect(violations).toHaveLength(1)
			expect(violations[0]?.rule).toBe(control.rule)
			expect(control.line === undefined || violations[0]?.line === control.line).toBe(true)
			expect(control.message === undefined || violations[0]?.message === control.message).toBe(true)
		},
	)
})

describe('rule map policy', () => {
	it.for(RULES_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			const violations = inspectPolicyControl(control)
			expect(violations).toHaveLength(1)
			expect(violations[0]?.rule).toBe(control.rule)
			expect(control.message === undefined || violations[0]?.message === control.message).toBe(true)
		},
	)
})

describe('portability policy', () => {
	it.for(PORTABILITY_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			const violations = inspectPolicyControl(control)
			expect(violations).toHaveLength(1)
			expect(violations[0]?.rule).toBe(control.rule)
			expect(control.message === undefined || violations[0]?.message === control.message).toBe(true)
		},
	)

	it('rejects a character Windows refuses inside a path segment', () => {
		// A Windows host refuses to create this name, so the population itself is the control.
		expect(inspectPolicyFilenamePaths(['src/worker/read<write>.ts'])).toEqual([
			{
				rule: 'portability',
				path: 'src/worker/read<write>.ts',
				message: 'path segments avoid the characters Windows refuses',
			},
		])
	})

	it('rejects sibling paths that differ by case alone', () => {
		// A Windows host folds the pair into one file, so the population itself is the control.
		expect(inspectPolicyFilenamePaths(['guides/Readme.md', 'guides/readme.md'])).toEqual([
			{
				rule: 'portability',
				path: 'guides/readme.md',
				message: 'path differs from guides/Readme.md by case alone',
			},
		])
	})

	it('accepts sibling paths that differ by more than case', () => {
		expect(
			inspectPolicyFilenamePaths([
				'guides/readme.md',
				'guides/readmes.md',
				'src/worker/helpers.ts',
			]),
		).toEqual([])
	})

	it('rejects a shell-family file outside scripts whatever its case, and a non-shell file inside it', () => {
		expect(
			inspectPolicyShellPaths([
				'src/run.sh',
				'tools/BUILD.PY',
				'scripts/probe.ts',
				'scripts/a/b.cmd',
			]),
		).toEqual([
			{
				rule: 'portability',
				path: 'src/run.sh',
				message: 'shell, PowerShell, Python, and batch files sit only in scripts',
			},
			{
				rule: 'portability',
				path: 'tools/BUILD.PY',
				message: 'shell, PowerShell, Python, and batch files sit only in scripts',
			},
			{
				rule: 'portability',
				path: 'scripts/probe.ts',
				message: 'scripts holds .sh files and nothing else',
			},
			{
				rule: 'portability',
				path: 'scripts/a/b.cmd',
				message: 'scripts holds .sh files and nothing else',
			},
		])
	})

	it('accepts a shell file at any depth inside scripts and every other file elsewhere', () => {
		expect(
			inspectPolicyShellPaths([
				'scripts/deps.sh',
				'scripts/DEPS.SH',
				'scripts/nested/hook.sh',
				'src/worker/helpers.ts',
				'package.json',
				'.gitattributes',
				'build.shared.ts',
			]),
		).toEqual([])
	})

	it('reads files only: a directory named like a shell file or inside scripts is no violation', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-shells-' })
		try {
			scratch.write('src/tools.py/index.ts', 'export {}\n')
			scratch.write('scripts/nested/deps.sh', '#!/usr/bin/env bash\n')
			scratch.write('src/run.sh', '#!/usr/bin/env bash\n')
			// The refused file arrives beside the directories, so an empty result elsewhere is a read
			// that reached the population rather than one that found nothing.
			expect(inspectPolicyShells(scratch.path)).toEqual([
				{
					rule: 'portability',
					path: 'src/run.sh',
					message: 'shell, PowerShell, Python, and batch files sit only in scripts',
				},
			])
		} finally {
			scratch.destroy()
		}
	})
})

describe('permission policy', () => {
	it.for(PERMISSION_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			expect(
				inspectPolicyControl(control).filter((violation) => violation.rule === 'permission'),
			).toEqual(control.violations)
		},
	)

	it('reports nothing for a workspace without a permission file and refuses one planted there', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-settings-' })
		try {
			expect(inspectPolicySettings(scratch.path)).toEqual([])
			// The control: a permission file with an empty deny list, planted in the same workspace,
			// reports, so the empty result is the absent file and not a reader that reads nothing.
			scratch.write(POLICY_SETTINGS_FILE, renderPolicySettings([], []))
			expect(inspectPolicySettings(scratch.path)).toContainEqual({
				rule: 'permission',
				path: '.claude/settings.json',
				message:
					'permission deny list leaves git checkout * open, which .agents/orchestration.md § Permission floor forbids: add Bash(git checkout *)',
			})
		} finally {
			scratch.destroy()
		}
	})

	it('holds the shipped permission file to the permission laws', () => {
		expect(isPolicyFile(process.cwd(), POLICY_SETTINGS_FILE)).toBe(true)
		expect(inspectPolicySettings(process.cwd())).toEqual([])
	})
})

describe('dist import policy', () => {
	it.for(DIST_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			expect(
				inspectPolicyControl(control).filter((violation) => violation.rule === 'dist'),
			).toEqual(control.violations)
		},
	)

	// The valid file beside the broken one proves the sweep ran over the workspace and refused the
	// file it could not read, rather than reporting nothing because it read nothing.
	it('reports a file the parser refuses and still reads the files beside it', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-dist-' })
		try {
			scratch.write('src/core/valid.ts', "import '../../dist/src/core/index.js'\n")
			scratch.write('src/core/broken.ts', 'export const = \n')
			const violations = inspectPolicyDist(scratch.path)
			expect(violations).toHaveLength(2)
			expect(violations[0]).toMatchObject({ rule: 'dist', path: 'src/core/broken.ts' })
			expect(violations[0]?.message.startsWith('tracked TypeScript parses: ')).toBe(true)
			expect(violations[1]).toEqual({
				rule: 'dist',
				path: 'src/core/valid.ts',
				message: `${DIST_POLICY_MESSAGE}: ../../dist/src/core/index.js`,
			})
		} finally {
			scratch.destroy()
		}
	})

	it('holds the tracked TypeScript of this workspace clear of dist', () => {
		expect(inspectPolicyDist(process.cwd())).toEqual([])
	}, 20_000)
})

describe('text integrity policy', () => {
	it.for(TEXT_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			expect(
				inspectPolicyControl(control).filter((violation) => violation.rule === 'text'),
			).toEqual(control.violations)
		},
	)

	// A text fixture is a JavaScript string and cannot hold a byte sequence UTF-8 never carries, so
	// the bytes are written directly. The valid file beside the broken one proves the sweep ran
	// over the workspace and refused one file rather than every file.
	it('rejects a file whose bytes are not UTF-8 and accepts the same file once they are', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-text-' })
		try {
			mkdirSync(join(scratch.path, 'src'), { recursive: true })
			writeFileSync(join(scratch.path, 'src', 'valid.ts'), Uint8Array.of(0x61, 0xc3, 0xa8, 0x0a))
			writeFileSync(join(scratch.path, 'src', 'broken.ts'), Uint8Array.of(0x61, 0xc3, 0x28, 0x0a))
			expect(inspectPolicyText(scratch.path)).toEqual([
				{ rule: 'text', path: 'src/broken.ts', message: 'text decodes as UTF-8' },
			])
			writeFileSync(join(scratch.path, 'src', 'broken.ts'), Uint8Array.of(0x61, 0xc3, 0xa8, 0x0a))
			expect(inspectPolicyText(scratch.path)).toEqual([])
		} finally {
			scratch.destroy()
		}
	})

	it('holds the authored and source text of this workspace to clean UTF-8', () => {
		expect(inspectPolicyText(process.cwd())).toEqual([])
	})
})

describe('prose policy', () => {
	it.for(PROSE_POLICY_CONTROLS)(
		'passes the control that $label [membership: $membership]',
		(control) => {
			const violations = inspectPolicyControl(control).filter(
				(violation) => violation.rule === 'prose',
			)
			expect(violations).toHaveLength(1)
			expect(violations[0]?.message).toBe(control.message)
			expect(violations[0]?.line).toBe(control.line)
		},
	)

	// A mirror is excluded from the term sweep, so the exclusion needs evidence rather than
	// silence. The catalog table is that evidence, and it is a second mechanism: it is regenerated
	// from the registry and names the fleet, while the guides directory names what this checkout
	// holds. A guide neither side accounts for reports.
	it('accounts for every top-level guide as this package, the index, or a catalog row', () => {
		const root = process.cwd()
		const own = readPolicyPackage(root)
		if (own === undefined) throw new Error('The workspace manifest declares no name')
		const guides = readPolicyProse(root).filter((path) => POLICY_MIRROR_PATTERN.test(path))
		expect(guides.length).toBeGreaterThan(0)
		expect(guides.filter((path) => isPolicyStray(root, path))).toEqual([])
		const other = readPolicyCatalog(root).find((name) => name !== own)
		if (other === undefined) throw new Error('The catalog registers no other package')
		expect(isPolicyMirror(root, `guides/${other}.md`)).toBe(true)
		expect(isPolicyMirror(root, `guides/${own}.md`)).toBe(false)
		expect(isPolicyMirror(root, 'guides/README.md')).toBe(false)
		expect(isPolicyStray(root, `guides/${own}.md`)).toBe(false)
		expect(isPolicyStray(root, 'guides/README.md')).toBe(false)
		// The control: a name no catalog row registers is a stray whatever the directory holds.
		expect(isPolicyStray(root, 'guides/absent.md')).toBe(true)
	})

	it('reads the guide name a top-level path carries for another package to account for', () => {
		const root = process.cwd()
		const own = readPolicyPackage(root)
		if (own === undefined) throw new Error('The workspace manifest declares no name')
		expect(readPolicyGuide(root, 'guides/other.md')).toBe('other')
		expect(readPolicyGuide(root, `guides/${own}.md`)).toBeUndefined()
		expect(readPolicyGuide(root, 'guides/README.md')).toBeUndefined()
		expect(readPolicyGuide(root, 'guides/nested/other.md')).toBeUndefined()
		expect(readPolicyGuide(root, 'AGENTS.md')).toBeUndefined()
	})

	it('reads the authored Markdown population and excludes the directories it names', () => {
		const paths = readPolicyProse(process.cwd())
		expect(paths).toContain('README.md')
		expect(paths).toContain('AGENTS.md')
		expect(paths).toContain('guides/README.md')
		expect(paths).toContain(POLICY_CATALOG_FILE)
		expect(paths.some((path) => path.startsWith('node_modules/'))).toBe(false)
		expect(paths.some((path) => path.startsWith('dist/'))).toBe(false)
		expect(paths.some((path) => path.startsWith('tmp/'))).toBe(false)
		expect(paths.some((path) => path.startsWith('.orkestrel/'))).toBe(false)
		expect(paths.some((path) => path.startsWith('.venv/'))).toBe(false)
	})

	it('parses workspace ignore directory exclusions while skipping globs, negations, and protected roots', () => {
		const parsed = parsePolicyProseExclusions(
			[
				'# comment',
				'',
				'!keep/',
				'*.md',
				'build*',
				'../outside/',
				'./anchored-dir/',
				'/root-only/',
				'vendor/',
				'data/cache/',
				'guides/',
				'.claude/rules/',
				'src/',
				'tests/',
				...POLICY_PROSE_PROTECTED.map((directory) => `${directory}/`),
			].join('\n'),
		)
		expect([...parsed.names].sort()).toEqual(['vendor'])
		expect([...parsed.paths].sort()).toEqual(['anchored-dir', 'data/cache', 'root-only'])
	})

	it('applies anchored workspace ignore paths only at the repository root and returns empty sets without .gitignore', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-gitignore-' })
		try {
			expect(readPolicyProseExclusions(scratch.path)).toEqual({
				names: new Set(),
				paths: new Set(),
			})
			scratch.write('package.json', PROSE_POLICY_MANIFEST)
			writePolicySurfaceHost(scratch)
			scratch.write('.gitignore', '/cache/\n')
			scratch.write('cache/README.md', '# Root cache\n\nA reader should skip this directory.\n')
			scratch.write('docs/cache/README.md', '# Nested cache\n\nA reader arrives via this term.\n')
			expect(readPolicyProse(scratch.path)).toEqual(['docs/cache/README.md'])
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'prose',
					path: 'docs/cache/README.md',
					line: 3,
					message: 'prose carries no banned term: via (through, by using)',
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('refuses to let .gitignore silence protected directories, wildcards, or README.md', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-protected-ignore-' })
		try {
			scratch.write('package.json', PROSE_POLICY_MANIFEST)
			scratch.write('.gitignore', 'guides/\n.claude/\nsrc/\n*\n.*\nREADME.md\n')
			scratch.write('AGENTS.md', createPolicyRuleMap([`${POLICY_RULE_ROOT}/local.md`]))
			scratch.write(`${POLICY_RULE_ROOT}/local.md`, '# Local\n\nA reader should see this.\n')
			scratch.write('guides/sample.md', '# Sample\n\nA reader arrives via this term.\n')
			scratch.write('README.md', '# Front page\n\nA reader should read this.\n')
			const prosePaths = inspectPolicyWorkspace(scratch.path)
				.filter((violation) => violation.rule === 'prose')
				.map((violation) => violation.path)
			expect(prosePaths).toEqual([`${POLICY_RULE_ROOT}/local.md`, 'README.md', 'guides/sample.md'])
		} finally {
			scratch.destroy()
		}
	})

	it('excludes .venv and .gitignore-excluded non-protected directories from text integrity sweeps', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-venv-text-' })
		try {
			scratch.write('package.json', PROSE_POLICY_MANIFEST)
			scratch.write('.gitignore', 'vendor/\n')
			scratch.write('.venv/pkg/README.md', '# Env\n\nbell \u0007\n')
			scratch.write('vendor/README.md', '# Vendor\n\nbell \u0007\n')
			scratch.write('README.md', '# Front page\n\ncolor \u001B[31m\n')
			expect(inspectPolicyText(scratch.path)).toEqual([
				{
					rule: 'text',
					path: 'README.md',
					line: 3,
					message: 'text carries no replacement, byte-order, or control character: \\u001B',
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('keeps unanchored workspace ignore names from excluding directories inside protected roots', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-protected-nested-' })
		try {
			scratch.write('package.json', PROSE_POLICY_MANIFEST)
			scratch.write('.gitignore', 'references/\n')
			scratch.write(
				'vendor/references/README.md',
				'# Vendor\n\nA reader should skip this directory.\n',
			)
			scratch.write(
				'.agents/skills/sample/references/guide.md',
				'# Ref\n\nA reader arrives via this term.\n',
			)
			expect(readPolicyProse(scratch.path)).toEqual(['.agents/skills/sample/references/guide.md'])
			expect(inspectPolicyProse(scratch.path)).toEqual([
				{
					rule: 'prose',
					path: '.agents/skills/sample/references/guide.md',
					line: 3,
					message: 'prose carries no banned term: via (through, by using)',
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('excludes agent worktrees under .claude/worktrees while still inspecting .claude/rules', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-worktrees-' })
		try {
			scratch.write('package.json', PROSE_POLICY_MANIFEST)
			scratch.write('AGENTS.md', createPolicyRuleMap([`${POLICY_RULE_ROOT}/local.md`]))
			scratch.write(`${POLICY_RULE_ROOT}/local.md`, '# Local\n\nA reader arrives via this term.\n')
			scratch.write(
				'.claude/worktrees/lane/README.md',
				'# Worktree\n\nA reader should stay excluded.\n',
			)
			expect(readPolicyProse(scratch.path)).toEqual(['.claude/rules/local.md', 'AGENTS.md'])
			expect(inspectPolicyProse(scratch.path)).toEqual([
				{
					rule: 'prose',
					path: '.claude/rules/local.md',
					line: 3,
					message: 'prose carries no banned term: via (through, by using)',
				},
			])
		} finally {
			scratch.destroy()
		}
	})
})

describe('denylist currency', () => {
	// The denylist is a second copy of one column of the substitution table, so it drifts the
	// moment a row is added or removed. Reading the table itself is the mechanism that could
	// disagree with the copy, and every row has to land in exactly one of the two sets: matched
	// unconditionally, or left to a reader because the row has a permitted sense.
	// A target reads `.claude/rules/writing.md` from the installed scaffold copy rather than
	// authoring it (the canon paragraph `src/core/templates.ts` emits into a generated `AGENTS.md`),
	// so the table exists only where the workspace authors it. There the denylist and the table ship
	// from one release; here they can drift, so the comparison runs here.
	it.skipIf(!isPolicyFile(process.cwd(), POLICY_TERM_FILE))(
		'registers every substitution-table term as either matched or judged',
		() => {
			const registered = new Set([
				...POLICY_BANNED_TERMS.map((entry) => entry.term),
				...POLICY_JUDGED_TERMS,
			])
			const table = readPolicyTerms(readFileSync(join(process.cwd(), POLICY_TERM_FILE), 'utf8'))
			expect(table.length > 0).toBe(true)
			expect([...registered].sort()).toEqual([...new Set(table)].sort())
		},
	)

	it('reports a table row neither set names', () => {
		// The control: a table carrying one row outside the membership, which the reader returns
		// and neither set holds, so the preceding comparison would fail on it.
		const fixture = [
			'# Fixture',
			'',
			POLICY_TERM_HEADING,
			'',
			'| Term | Replacement |',
			'| ---- | ----------- |',
			'| `should` | `must` |',
			'| `henceforth` (formal) | `after this` |',
			'',
			'## Not adopted',
			'',
			'| `unreached` | Outside the table |',
		].join('\n')
		const table = readPolicyTerms(fixture)
		expect(table).toEqual(['should', 'henceforth'])
		const registered = new Set([
			...POLICY_BANNED_TERMS.map((entry) => entry.term),
			...POLICY_JUDGED_TERMS,
		])
		expect(table.filter((term) => !registered.has(term))).toEqual(['henceforth'])
	})
})

describe('repository policy', () => {
	it('enforces the workspace policy laws including surface ownership', () => {
		expect(inspectPolicyWorkspace(process.cwd())).toEqual([])
	}, 20_000)

	// A target reads the canon from the installed package, so its tree carries the
	// pointer pair and no `.agents/` directory, no rule map, and no skill bridges.
	// This vendored suite runs there, and every inspector it routes through has to
	// stay silent on that shape.
	it('accepts a target holding the pointer and no canon tree', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-pointer-' })
		try {
			writePolicySurfaceHost(scratch)
			scratch.write(
				'AGENTS.md',
				'# AGENTS.md\n\nRead `node_modules/@orkestrel/scaffold/dist/host/AGENTS.md` for the canon.\n',
			)
			scratch.write(POLICY_SETTINGS_FILE, renderPolicySettings([], PERMISSION_POLICY_DENY))
			scratch.write(
				'.claude/agents/orkestrel.md',
				'# Orkestrel\n\nThe agent carrying the package catalog.\n',
			)
			scratch.write(
				'package.json',
				'{\n\t"name": "target",\n\t"private": true,\n\t"scripts": {\n\t\t"test": "vitest run"\n\t}\n}\n',
			)
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([])
			// The control: the same workspace with one canonical skill planted and no
			// bridge beside it reports the twin violation, so the preceding empty result is a
			// sweep that ran rather than a sweep with nothing it could report.
			scratch.write(`${SKILL_FAMILY_ROOT}/sample/SKILL.md`, SKILL_POLICY_TEXT)
			scratch.write(`${SKILL_FAMILY_ROOT}/sample/agents/openai.yaml`, createSkillMetadata('sample'))
			expect(inspectPolicyWorkspace(scratch.path)).toEqual([
				{
					rule: 'bridge',
					path: `${SKILL_BRIDGE_ROOT}/sample`,
					message: 'canonical skill has a matching provider bridge directory',
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('reaches every branch of the workspace-authored path population', () => {
		const paths = readPolicyPaths(process.cwd())
		expect(paths).toContain('tests/setupPolicy.ts')
		expect(paths).toContain('.claude/settings.json')
		expect(paths).toContain('package.json')
		expect(paths).toContain('.gitattributes')
	})

	it('keeps every workspace path, script, and source portable', () => {
		expect(inspectPolicyPortability(process.cwd())).toEqual([])
	})
})

describe('policy configuration wiring', () => {
	it('reports a rule no top-level or override rules record enables', () => {
		const configuration = { rules: {}, overrides: [{ files: ['*.ts'], rules: {} }] }
		expect(inspectPolicyCoverage(configuration, ['policy/no-mocking'], [])).toEqual([
			'policy/no-mocking is enabled by no top-level or override rules record',
		])
	})

	it('reports a population no override files list declares exactly', () => {
		const configuration = { rules: {}, overrides: [{ files: ['app/**/*.ts'], rules: {} }] }
		expect(inspectPolicyCoverage(configuration, [], [['src/**/*.ts', 'app/**/*.ts']])).toEqual([
			'no override files list declares the population exactly: src/**/*.ts app/**/*.ts',
		])
	})

	it('counts a rule as enabled only at error severity, in the string or an array first member', () => {
		const configuration = {
			rules: { 'rule/top-off': 'off', 'rule/top-warn': ['warn'], 'rule/top-error': 'error' },
			overrides: [
				{
					files: ['a/**'],
					rules: { 'rule/scoped-off': 'off', 'rule/scoped-error': ['error', {}] },
				},
			],
		}
		expect(
			inspectPolicyCoverage(
				configuration,
				['rule/top-off', 'rule/top-warn', 'rule/top-error', 'rule/scoped-off', 'rule/scoped-error'],
				[],
			),
		).toEqual(
			['rule/top-off', 'rule/top-warn', 'rule/scoped-off'].map(
				(rule) => `${rule} is enabled by no top-level or override rules record`,
			),
		)
	})

	it('reports a configuration that is not a record', () => {
		expect(inspectPolicyCoverage([], [], [])).toEqual(['Oxlint configuration must be a record'])
	})
})

describe('instruction policy ceilings and directives', () => {
	it('accepts a clean canon workspace within every ceiling and directive rule', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-canon-' })
		try {
			expect(POLICY_MAX_BULLET_LENGTH).toBe(240)
			expect(POLICY_CAPS).toEqual({
				agents: { hard: 12_000, target: 10_500 },
				orchestration: { hard: 12_000, target: 10_500 },
				subpage: { hard: 8_000, target: 6_500 },
				rule: { hard: 20_000, target: 16_000 },
				agent: { hard: 20_000, target: 16_000 },
				skill: { hard: 16_000, target: 12_000 },
				reference: { hard: 128_000, target: 64_000 },
			})
			scratch.write('AGENTS.md', '# AGENTS.md\n\n- Keep standing directives concise.\n')
			scratch.write('.agents/orchestration.md', '# Orchestration\n\n- Route each unit by size.\n')
			scratch.write(
				'.agents/orchestration/plan.md',
				'# Plan\n\n- Update the ledger after probes.\n',
			)
			scratch.write(
				'.claude/rules/sample.md',
				[
					'# Sample rules',
					'',
					'- Validate every path before reading it.',
					'',
					'```markdown',
					`- ${'x'.repeat(260)}`,
					'- Recorded 2026-01-01 in order to test fences.',
					'```',
					'',
				].join('\n'),
			)
			scratch.write(
				'.claude/agents/orkestrel.md',
				[
					'# Orkestrel',
					'',
					'<!-- orkestrel:catalog -->',
					`- ${'c'.repeat(260)}`,
					'Updated 2026-01-01 in order to regenerate.',
					'<!-- /orkestrel:catalog -->',
					'',
				].join('\n'),
			)
			scratch.write(
				'.agents/skills/sample/SKILL.md',
				[
					'---',
					'name: sample',
					'description: >-',
					`  ${'d'.repeat(260)}`,
					'---',
					'',
					'# Sample skill',
					'',
					'- Run the single scoped check after editing.',
					'',
				].join('\n'),
			)
			scratch.write(
				'.agents/skills/sample/references/guide.md',
				`# Ref\n\n- ${'r'.repeat(260)}\n- Measured 2026-01-01 in order to skip.\n`,
			)
			scratch.write(
				'guides/sample.md',
				`# Guide\n\n- ${'g'.repeat(260)}\n- Added 2026-01-01 in order to document.\n`,
			)
			scratch.write('README.md', '# Readme\n\nShipped 2026-01-01 in order to test exclusions.\n')
			scratch.write('.agents/platforms/windows.md', '# Windows\n\nMeasured 2026-01-01.\n')
			expect(inspectPolicyCaps(scratch.path)).toEqual([])
			expect(inspectPolicyDirectives(scratch.path)).toEqual([])
		} finally {
			scratch.destroy()
		}
	})

	it('keeps vendored consumers without .agents/ clean for directives while checking AGENTS.md and orkestrel.md ceilings', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-vendored-' })
		try {
			scratch.write('AGENTS.md', '# AGENTS.md\n\nRead node_modules/@orkestrel/scaffold.\n')
			scratch.write('.claude/agents/orkestrel.md', '# Orkestrel\n\nCatalog pointer.\n')
			scratch.write(
				'.claude/rules/local.md',
				`# Local\n\n- ${'a'.repeat(POLICY_CAPS.rule.hard + 10)}\nMeasured 2026-01-01 in order to check isolation.\n`,
			)
			expect(inspectPolicyCaps(scratch.path)).toEqual([])
			expect(inspectPolicyDirectives(scratch.path)).toEqual([])

			scratch.write('AGENTS.md', 'a'.repeat(POLICY_CAPS.agents.hard + 1))
			expect(inspectPolicyCaps(scratch.path)).toEqual([
				expect.objectContaining({ rule: 'rules', path: 'AGENTS.md' }),
			])
			expect(inspectPolicyDirectives(scratch.path)).toEqual([])

			scratch.write('AGENTS.md', '# AGENTS.md\n')
			scratch.write('.claude/agents/orkestrel.md', 'b'.repeat(POLICY_CAPS.agent.hard + 1))
			expect(inspectPolicyCaps(scratch.path)).toEqual([
				expect.objectContaining({ rule: 'rules', path: '.claude/agents/orkestrel.md' }),
			])
		} finally {
			scratch.destroy()
		}
	})

	it('excludes the generated catalog block from the orkestrel.md byte ceiling', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-catalog-cap-' })
		try {
			scratch.write('AGENTS.md', '# AGENTS.md\n')
			scratch.write(
				'.claude/agents/orkestrel.md',
				[
					'# Orkestrel',
					'',
					'<!-- orkestrel:catalog -->',
					'x'.repeat(POLICY_CAPS.agent.hard + 100),
					'<!-- /orkestrel:catalog -->',
					'',
				].join('\n'),
			)
			expect(inspectPolicyCaps(scratch.path)).toEqual([])

			scratch.write(
				'.claude/agents/orkestrel.md',
				[
					'p'.repeat(POLICY_CAPS.agent.hard + 1),
					'',
					'<!-- orkestrel:catalog -->',
					'| pkg | ver |',
					'<!-- /orkestrel:catalog -->',
					'',
				].join('\n'),
			)
			expect(inspectPolicyCaps(scratch.path)).toEqual([
				expect.objectContaining({ rule: 'rules', path: '.claude/agents/orkestrel.md' }),
			])
		} finally {
			scratch.destroy()
		}
	})

	it('reports each canon instruction tier that exceeds its hard byte ceiling', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-ceilings-' })
		try {
			scratch.write('.agents/orchestration.md', '# Orchestration\n')
			scratch.write('.agents/orchestration/sub.md', 's'.repeat(POLICY_CAPS.subpage.hard + 1))
			scratch.write('.claude/rules/wide.md', 'r'.repeat(POLICY_CAPS.rule.hard + 1))
			scratch.write('.agents/skills/sample/SKILL.md', 'k'.repeat(POLICY_CAPS.skill.hard + 1))
			scratch.write(
				'.agents/skills/sample/references/ref.md',
				'f'.repeat(POLICY_CAPS.reference.hard + 1),
			)
			expect(
				inspectPolicyCaps(scratch.path).map((violation) => ({
					rule: violation.rule,
					path: violation.path,
				})),
			).toEqual([
				{ rule: 'rules', path: '.agents/skills/sample/SKILL.md' },
				{ rule: 'rules', path: '.agents/orchestration/sub.md' },
				{ rule: 'rules', path: '.claude/rules/wide.md' },
				{ rule: 'rules', path: '.agents/skills/sample/references/ref.md' },
			])
		} finally {
			scratch.destroy()
		}
	})

	it('reports bullets over 240 normalized characters across continuations while ignoring tables and headings', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-bullets-' })
		try {
			scratch.write('.agents/orchestration.md', '# Orchestration\n')
			scratch.write(
				'.claude/rules/sample.md',
				[
					`# ${'h'.repeat(260)}`,
					'',
					`| ${'t'.repeat(260)} | ok |`,
					'| --- | --- |',
					'',
					`- ${'b'.repeat(POLICY_MAX_BULLET_LENGTH)}`,
					`- ${'w'.repeat(120)}`,
					`  ${'z'.repeat(121)}`,
					'',
				].join('\n'),
			)
			expect(inspectPolicyDirectives(scratch.path)).toEqual([
				{
					rule: 'prose',
					path: '.claude/rules/sample.md',
					line: 7,
					message: 'instruction bullet exceeds 240 characters (242)',
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('reports historical dates while passing literal YYYY-MM-DD tokens and platform files', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-dates-' })
		try {
			scratch.write('.agents/orchestration.md', '# Orchestration\n')
			scratch.write('.claude/rules/writing.md', '# Writing\n\n- Format dates as YYYY-MM-DD.\n')
			scratch.write('.agents/platforms/windows.md', '# Windows\n\nMeasured 2026-01-01.\n')
			scratch.write('.agents/transports/codex.md', '# Codex\n\n- Measured 2026-03-03 on a host.\n')
			scratch.write(
				'.claude/rules/sample.md',
				[
					'# Sample',
					'',
					'- Recorded 2026-01-01 during setup.',
					'',
					'```text',
					'2026-02-02',
					'```',
					'',
				].join('\n'),
			)
			expect(inspectPolicyDirectives(scratch.path)).toEqual([
				{
					rule: 'prose',
					path: '.agents/transports/codex.md',
					line: 3,
					message: 'instruction file carries historical date: 2026-03-03',
				},
				{
					rule: 'prose',
					path: '.claude/rules/sample.md',
					line: 3,
					message: 'instruction file carries historical date: 2026-01-01',
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('reports filler phrases while exempting writing.md substitutions table rows', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-filler-' })
		try {
			scratch.write('.agents/orchestration.md', '# Orchestration\n')
			scratch.write(
				'.claude/rules/writing.md',
				[
					'# Writing',
					'',
					'## Substitutions',
					'',
					'| Term | Replacement |',
					'| --- | --- |',
					'| `in order to` | `to` |',
					'| keep in mind | delete |',
					'',
				].join('\n'),
			)
			scratch.write(
				'.claude/rules/sample.md',
				[
					'# Sample',
					'',
					'- Run the check in order to confirm parity.',
					'- Keep in mind that timers remain deterministic.',
					'',
				].join('\n'),
			)
			expect(inspectPolicyDirectives(scratch.path)).toEqual([
				{
					rule: 'prose',
					path: '.claude/rules/sample.md',
					line: 3,
					message: 'instruction file carries filler phrase: in order to',
				},
				{
					rule: 'prose',
					path: '.claude/rules/sample.md',
					line: 4,
					message: 'instruction file carries filler phrase: keep in mind',
				},
			])
		} finally {
			scratch.destroy()
		}
	})

	it('reports duplicate directives across distinct canon files while exempting bridge files', () => {
		const scratch = createPolicyScratch({ prefix: 'orkestrel-policy-dupes-' })
		try {
			const directive =
				'Validate every untrusted path before spawning any child process in this workspace.'
			scratch.write('.agents/orchestration.md', '# Orchestration\n')
			scratch.write('AGENTS.md', `# AGENTS.md\n\n- ${directive}\n`)
			scratch.write(
				'.claude/rules/sample.md',
				[
					'# Sample',
					'',
					'- Validate every untrusted path before spawning',
					'  any child process in this workspace.',
					'',
				].join('\n'),
			)
			scratch.write('.claude/AGENTS.md', `# Bridge\n\n- ${directive}\n`)
			scratch.write('.gemini/GEMINI.md', `# Bridge\n\n- ${directive}\n`)
			scratch.write('.gemini/agents/orkestrel.md', `# Mirror\n\n- ${directive}\n`)
			scratch.write('.claude/skills/sample/SKILL.md', `# Skill bridge\n\n- ${directive}\n`)
			expect(inspectPolicyDirectives(scratch.path)).toEqual([
				{
					rule: 'prose',
					path: 'AGENTS.md',
					line: 3,
					message: 'duplicate directive also appears in .claude/rules/sample.md',
				},
			])
		} finally {
			scratch.destroy()
		}
	})
})
