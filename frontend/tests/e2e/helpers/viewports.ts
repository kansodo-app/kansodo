import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

const viewportWidths = [320, 375, 390, 428, 768, 834, 1024, 1280, 1440, 1920] as const;

export async function accessibility(page: Page, scope?: string) {
  const audit = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']);
  if (scope) audit.include(scope);
  const { violations } = await audit.analyze();
  expect(
    violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) })),
  ).toEqual([]);
}

export async function responsive(page: Page, name: string, scope?: string) {
  for (const width of viewportWidths) {
    await page.setViewportSize({ width, height: 900 });
    // Check the viewport and controls together after resize and font loading settle.
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            await document.fonts.ready;
            const controls = document.querySelectorAll<HTMLElement>(
              'button, input, select, textarea, dialog, .account-card, .task-toolbar, .profile-dropdown',
            );
            const clipped = Array.from(controls).flatMap((element) => {
              const { left, right, width } = element.getBoundingClientRect();
              if (!width || getComputedStyle(element).visibility === 'hidden') return [];
              const { scrollWidth, clientWidth } = element;
              const truncated =
                !element.matches('input, textarea') && scrollWidth > clientWidth + 2;
              if (left >= -1 && right <= innerWidth + 1 && !truncated) return [];
              const tag = element.outerHTML.slice(0, 180);
              return [{ tag, left, right, scrollWidth, clientWidth }];
            });
            const fits = document.documentElement.scrollWidth <= innerWidth;
            return { width: innerWidth, fits, clipped };
          }),
        { message: `${name} at ${width}px` },
      )
      .toEqual({ width, fits: true, clipped: [] });
  }
  await accessibility(page, scope);
}
