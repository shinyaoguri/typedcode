import { renderMarkdown } from '@typedcode/app-ui/markdown';
import type { HelpContent } from './content.js';
import { HELP_SECTIONS } from './helpLink.js';

/** 目次と本文を入れる */
export function renderHelp({ title, sections }: HelpContent, nav: HTMLElement, main: HTMLElement): void {
  document.title = title;
  nav.setAttribute('aria-label', title);

  const list = document.createElement('ul');
  const heading = document.createElement('h1');
  heading.textContent = title;
  const parts = HELP_SECTIONS.map((id) => {
    const link = document.createElement('a');
    link.href = `#${id}`;
    link.textContent = sections[id].heading;
    const item = document.createElement('li');
    item.append(link);
    list.append(item);

    const section = document.createElement('section');
    section.id = id;
    const sectionHeading = document.createElement('h2');
    sectionHeading.textContent = sections[id].heading;
    const body = document.createElement('div');
    body.innerHTML = renderMarkdown(sections[id].body);
    section.append(sectionHeading, ...body.childNodes);
    return section;
  });
  nav.replaceChildren(list);
  main.replaceChildren(heading, ...parts);
}
