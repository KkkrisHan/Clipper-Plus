import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const manifest = JSON.parse(readFileSync('src/manifest.safari.json', 'utf8'));
const read = (file: string) => readFileSync(`xcode/Obsidian Web Clipper/${file}`, 'utf8');
const project = 'Obsidian Web Clipper.xcodeproj';
const settings = read(`${project}/project.pbxproj`);
const bundleId = 'io.github.KkkrisHan.Clipper-Plus';

it('keeps all Safari Debug and Release products in sync with the WebExtension', () => {
	const targets = Array.from(settings.matchAll(/buildSettings = \{([\s\S]*?)\};\s*name = (Debug|Release);/g))
		.filter(([, block]) => block.includes('PRODUCT_BUNDLE_IDENTIFIER'));
	expect(targets).toHaveLength(8);
	const build = targets[0][1].match(/CURRENT_PROJECT_VERSION = ([1-9]\d*);/)?.[1];
	expect(build).toBeDefined();
	for (const [, block] of targets) {
		const extension = block.includes('(Extension)/Info.plist');
		const name = manifest.name + (extension ? ' Extension' : '');
		const id = bundleId + (extension ? '.Extension' : '');
		expect(block).toContain(`CURRENT_PROJECT_VERSION = ${build};`);
		expect(block).toContain(`MARKETING_VERSION = ${manifest.version};`);
		expect(block).toContain(`PRODUCT_BUNDLE_IDENTIFIER = "${id}";`);
		expect(block).toContain(`PRODUCT_NAME = "${name}";`);
		expect(block).toContain(`INFOPLIST_KEY_CFBundleDisplayName = "${name}";`);
	}
});

it.each(['iOS', 'macOS'])('uses the shared extension identifier for %s Safari sync without overrides', platform => {
	const plist = read(`${platform} (Extension)/Info.plist`);
	expect(plist).toContain('<string>com.apple.Safari.web-extension</string>');
	expect(plist).not.toContain('SFSafariCorresponding');
	expect(settings).not.toContain('SFSafariCorresponding');
});

it('uses the same Safari app and extension identities for launch, embedding and preferences', () => {
	expect(read('Shared (App)/ViewController.swift')).toContain(`extensionBundleIdentifier = "${bundleId}.Extension"`);
	expect(settings).not.toContain('DEVELOPMENT_TEAM = 6JSW4SJWN9;');
	expect(settings).toContain(`path = "${manifest.name} Extension.appex"`);
	expect(settings).toContain(`path = "${manifest.name}.app"`);
	for (const platform of ['iOS', 'macOS']) {
		const scheme = read(`${project}/xcshareddata/xcschemes/Obsidian Web Clipper (${platform}).xcscheme`);
		expect(scheme).toContain(`BuildableName = "${manifest.name}.app"`);
		expect(scheme).toContain(`BlueprintName = "${manifest.name} (${platform})"`);
		expect(settings).toContain(`name = "${manifest.name} (${platform})";`);
	}
	expect(read('macOS (App)/Base.lproj/Main.storyboard')).toContain('customModule="Clipper_Plus"');
});
