import { describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian-test-mocks/obsidian';
import CompileLossCheckPlugin from '../src/main';
import { MAX_SCENES, checkCompile, compareParagraphs, fileStamp, joinPath, normalizeText, parseSceneOrder, reportPath, splitParagraphs } from '../src/check';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/settings';
import { bindPro, isPro } from '../src/pro';
import manifest from '../manifest.json';

const INDEX_A = '---\nlongform:\n  format: scenes\n  scenes: [A]\n---\n';

describe('review regressions', () => {
	it('checks text between two rules at the start of a scene when it is not YAML properties', () => {
		const scene = '---\nThe keeper lit the lamp at dusk.\n---\n\nBody.\n';
		const r = checkCompile({ indexPath: 'I.md', indexText: INDEX_A, outputPath: 'O.md', outputText: 'Body.\n', files: { 'A.md': scene } });
		expect(r.status).toBe('mismatch');
		expect(r.unmatched.map((u) => u.text)).toEqual(['--- The keeper lit the lamp at dusk. ---']);
		expect(r.unmatched[0].places).toEqual([{ path: 'A.md', line: 1 }]);
	});

	it('still ignores YAML properties and an empty block at the start of a note', () => {
		expect(splitParagraphs('---\ntitle: One\ntags: [a]\n---\n\nBody.\n')).toEqual([{ text: 'Body.', line: 6 }]);
		expect(splitParagraphs('---\n---\nBody.\n')).toEqual([{ text: 'Body.', line: 3 }]);
	});

	it('skips each kind of thematic break that the README names', () => {
		expect(splitParagraphs('A.\n\n---\n\nB.\n\n***\n\nC.\n\n___\n\nD.\n\n* * *\n').map((p) => p.text)).toEqual(['A.', 'B.', 'C.', 'D.']);
	});

	it('does not read the scenes of a project over the scene limit', async () => {
		const names = Array.from({ length: MAX_SCENES + 1 }, (_, i) => `S${i}`);
		const files: Record<string, string> = { 'I.md': `---\nlongform:\n  format: scenes\n  scenes: ${JSON.stringify(names)}\n---\n`, 'O.md': 'Alpha.\n' };
		for (const n of names) files[`${n}.md`] = 'Alpha.\n';
		const app = App.createConfigured__({ files });
		const plugin = new CompileLossCheckPlugin(app as never, manifest as never);
		await plugin.loadSettings();
		const read = app.vault.read.bind(app.vault);
		let reads = 0;
		app.vault.read = ((f: never) => {
			reads++;
			return read(f);
		}) as never;
		const out = await plugin.runCheck('I.md', ['O.md']);
		expect(out.runs[0].result.status).toBe('incomplete');
		expect(out.runs[0].result.errors).toEqual([`The scene list has ${MAX_SCENES + 1} scenes. The limit is ${MAX_SCENES}.`]);
		expect(reads).toBe(2);
	});
});

describe('defensive edge cases', () => {
	it('handles null, undefined, BOM, CRLF, and standalone CR in text and scene parsing', () => {
		expect(normalizeText(null as unknown as string)).toBe('');
		expect(normalizeText('\uFEFFHello   world\r\n')).toBe('Hello world');
		expect(splitParagraphs(null as unknown as string)).toEqual([]);
		expect(splitParagraphs('\uFEFF---\r\ntitle: One\r\n---\r\n\r\nFirst\r\nline.\r\n\r\nSecond.\r')).toEqual([
			{ text: 'First line.', line: 5 },
			{ text: 'Second.', line: 8 },
		]);
		const bomIndex = '\uFEFF---\r\nlongform:\r\n  format: scenes\r\n  sceneFolder: Scenes\r\n  scenes:\r\n    - Intro\r\n---\r\n';
		const order = parseSceneOrder('Book\\Index.md', bomIndex);
		expect(order.errors).toEqual([]);
		expect(order.scenes).toEqual([{ name: 'Intro', path: 'Book/Scenes/Intro.md', depth: 0 }]);
		expect(parseSceneOrder('I.md', null as unknown as string).errors).toEqual(['The index note has no frontmatter.']);
	});

	it('normalizes Windows paths and guards invalid dates, reserved names, and prototype keys', () => {
		expect(joinPath('Book\\Part1', '..\\Scenes\\A')).toBe('Book/Scenes/A');
		expect(joinPath(null as unknown as string, 'Scenes\\A')).toBe('Scenes/A');
		expect(fileStamp(new Date('invalid'))).toBe('0000-00-00 0000');
		expect(fileStamp(null as unknown as Date)).toBe('0000-00-00 0000');
		expect(reportPath('Reports\\2026', 'CON', [])).toBe('Reports/2026/Report CON.md');
		expect(reportPath('Reports', '\uFEFF   ', [])).toBe('Reports/Compile check.md');
		expect(reportPath('', 'Check\r\nName.', null as unknown as string[])).toBe('Check--Name.md');
		const cmp = compareParagraphs(
			[{ path: 'Book\\A.md', paragraphs: [{ text: 'Skip me.', line: 1 }] }],
			[],
			{ paths: ['Book/A.md'] },
		);
		expect(cmp).toEqual({ checked: 0, excluded: 1, unmatched: [] });
		const protoCheck = checkCompile({
			indexPath: 'I.md',
			indexText: '---\nlongform:\n  format: scenes\n  scenes: [toString]\n---\n',
			outputPath: 'O.md',
			outputText: '',
			files: {},
		});
		expect(protoCheck.status).toBe('incomplete');
		expect(protoCheck.errors[0]).toContain('toString');
		expect(checkCompile(null as unknown as Parameters<typeof checkCompile>[0]).status).toBe('incomplete');
	});

	it('guards settings normalization and onunload cleanup safely', async () => {
		expect(normalizeSettings(['bad'] as never)).toEqual(DEFAULT_SETTINGS);
		const normalized = normalizeSettings({
			reportFolder: '\uFEFF\\Checks\\2026\\',
			history: [{ date: '2026-12-04', reportPath: 'r.md', indexPath: 'i.md', profile: '', outputPaths: [], status: 'pass', unmatched: Number.NaN }],
		});
		expect(normalized.reportFolder).toBe('Checks/2026');
		expect(normalized.history[0]!.unmatched).toBe(0);

		const app = App.createConfigured__({
			files: {
				'Novel/Index.md': INDEX_A,
				'Novel/A.md': 'Alpha.\n',
				'Novel/Out.md': 'Alpha.\n',
			},
		});
		const plugin = new CompileLossCheckPlugin(app as never, manifest as never);
		await plugin.loadSettings();
		const run = await plugin.runCheck('Novel\\Index.md', ['Novel\\Out.md']);
		expect(run.runs[0]!.result.status).toBe('pass');

		bindPro({ isPro: () => true, onChange: () => () => undefined } as never);
		const close = vi.fn(() => { throw new Error('already closed'); });
		plugin.lastModal = { close } as never;
		expect(() => plugin.onunload()).not.toThrow();
		expect(close).toHaveBeenCalledTimes(1);
		expect(plugin.lastModal).toBeNull();
		expect(plugin.last).toBeNull();
		expect(plugin.pro).toBeNull();
		expect(isPro()).toBe(false);
	});
});
