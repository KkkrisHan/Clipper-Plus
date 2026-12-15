import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { engineLanguage, interfaceLanguage, texts } from './i18n';

type Pack = Record<string, { message: string; placeholders?: Record<string, { content: string }> }>;
const pack = (locale: string): Pack => JSON.parse(readFileSync(`src/_locales/${locale}/messages.json`, 'utf8'));
const english = pack('en');

// Prompt examples inside double quotes are translated, variable names are stable.
const tokens = (message: string) => (message.replace(/\{\{"[^"]+"\}\}/g, '{{"prompt"}}')
	.match(/\$(?:\w+\$|\d+)|\{\{.*?\}\}/g) ?? []).sort();

it.each(['en', 'zh_CN', 'zh_TW', 'ja'])('preserves all translation keys and placeholders in %s', locale => {
	const translations = pack(locale);
	expect(Object.keys(translations)).toHaveLength(411);
	expect(Object.keys(translations).sort()).toEqual(Object.keys(english).sort());
	for (const [key, entry] of Object.entries(english)) {
		const { message, placeholders } = translations[key];
		expect(message.trim(), key).not.toBe('');
		expect(tokens(message), key).toEqual(tokens(entry.message));
		expect(placeholders, key).toEqual(entry.placeholders);
		if (locale !== 'en' && key !== 'extensionName') expect(message, key).not.toBe(entry.message);
	}
});

it.each([
	['en-US', 'en', 'en', 'Retry'],
	['zh_CN', 'zh-CN', 'zh-CN', '重试'],
	['zh_TW', 'zh-TW', 'zh-CN', '重試'],
	['zh-Hant-HK', 'zh-TW', 'zh-CN', '重試'],
	['ja-JP', 'ja', 'ja', '再試行'],
])('selects video UI and native language independently for %s', (locale, ui, engine, retry) => {
	const language = interfaceLanguage(locale);
	expect(language).toBe(ui);
	expect(engineLanguage(locale)).toBe(engine);
	expect(texts(language).retry).toBe(retry);
	for (const key of ['subtitleUnknown', 'subtitleFailed', 'subtitleAlignmentPrompt'] as const) {
		expect(texts(language)[key]).toContain('Whisper');
		if (ui !== 'en') expect(texts(language)[key]).not.toBe(texts('en')[key]);
	}
});
