import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import GroupPublishedTools from '../../frontend/src/components/GroupPublishedTools';
import en from '../../locales/en.json';
import zh from '../../locales/zh.json';

it.each([
  { lng: 'zh', count: 80, summary: '80 个工具' },
  { lng: 'en', count: 1, summary: '1 tool' },
  { lng: 'en', count: 80, summary: '80 tools' },
])(
  'summarizes $count shared tools in $lng without expanding the route node',
  async ({ lng, count, summary }) => {
    const i18n = i18next.createInstance();
    await i18n.init({ lng, resources: { en: { translation: en }, zh: { translation: zh } } });
    const tools = Array.from({ length: count }, (_, index) => `shared_dashboard_tool_${index}`);
    const name = 'metrics-dashboard-team-readwrite';
    const html = renderToStaticMarkup(
      createElement(I18nextProvider, { i18n }, createElement(GroupPublishedTools, { name, tools })),
    );

    expect(html).toContain('data-route-source="server"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain(name);
    expect(html).toContain(summary);
    expect(html).not.toContain(`${count}/${count}`);
    expect(html).not.toContain('shared_dashboard_tool_');
    expect(html).not.toContain('<dialog');
  },
);
