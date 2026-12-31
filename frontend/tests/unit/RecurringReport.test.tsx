import { fireEvent, render, screen, within } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import SeriesHistory from '../../src/features/analytics/SeriesHistory';
import { api } from '../../src/shared/api';
import RecurringReport from '../../src/features/analytics/RecurringReport';
import { defaultPreferences, type SeriesPerformance } from '../../src/shared/contracts';

vi.mock('../../src/shared/api', () => ({ api: { seriesHistory: vi.fn() } }));

const example: SeriesPerformance = {
  id: 'walk',
  title: 'Walk',
  state: 'active',
  completed: 5,
  skipped: 1,
  missed: 0,
  generated: 6,
  paused: 1,
  resumed: 1,
  schedule_changed: 0,
  stopped: 0,
  on_time: 5,
  streak: 2,
  longest: 3,
};

it('keeps a single skip or on-time completion visible in a large series', () => {
  render(
    <RecurringReport
      series={[{ ...example, completed: 2500, skipped: 1, on_time: 1 }]}
      query=""
      preferences={defaultPreferences}
      period={{ start: '2018-01-01', end: '2026-01-31' }}
    />,
  );
  expect(screen.getByText('>99.9%')).toBeVisible();
  expect(screen.getByText('<0.1%')).toBeVisible();
});

it('separates punctuality, consistency and individual streaks', () => {
  const series = [
    example,
    {
      ...example,
      id: 'read',
      title: 'Read',
      state: 'paused' as const,
      completed: 1,
      on_time: 0,
      skipped: 0,
      missed: 1,
    },
  ];
  render(
    <RecurringReport
      series={series}
      query=""
      preferences={defaultPreferences}
      period={{ start: '2026-01-01', end: '2026-01-31' }}
    />,
  );
  expect(screen.getByText('Now · 1 active · 1 paused')).toBeVisible();
  expect(screen.getByText('75%')).toBeVisible();
  expect(screen.getByText('6 of 8 completed')).toBeVisible();
  expect(screen.queryByText('Longest streak in period')).toBeNull();
  const picker = screen.getByRole('combobox', { name: 'Series' });
  expect(picker).toHaveValue('All series');
  fireEvent.change(picker, { target: { value: 'WAL' } });
  expect(screen.getAllByRole('option')).toHaveLength(1);
  fireEvent.keyDown(picker, { key: 'Enter' });
  expect(picker).toHaveValue('Walk · active');
  expect(screen.getByText('83.3%')).toBeVisible();
  expect(screen.getByText('100%')).toBeVisible();
  expect(
    within(screen.getByText('Longest streak in period').parentElement!).getByText('3'),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'View series history' })).toBeVisible();
  fireEvent.change(picker, { target: { value: 'no match' } });
  expect(screen.getByText('No series found.')).toBeVisible();
  fireEvent.keyDown(picker, { key: 'Escape' });
  expect(picker).toHaveValue('Walk · active');
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole('option', { name: 'All series' }));
  expect(screen.getByText('75%')).toBeVisible();
});

it('keeps series filters when paging and cancels the previous request', async () => {
  const history = vi.mocked(api.seriesHistory);
  history
    .mockResolvedValueOnce({
      items: [
        {
          id: null,
          title: null,
          workspace_id: null,
          series_id: example.id,
          due_time: null,
          previous_due_time: null,
          kind: 'rescheduled',
          occurred_at: '2026-01-02T10:00:00Z',
          previous_due: '2026-01-03',
          due_date: '2026-01-05',
        },
      ],
      page: 1,
      page_size: 25,
      total: 26,
    })
    .mockRejectedValueOnce(new Error('History unavailable.'));
  render(
    <SeriesHistory
      series={example}
      query="priority=high"
      preferences={defaultPreferences}
      period={{ start: '2026-01-01', end: '2026-01-31' }}
      onClose={() => {}}
    />,
  );
  const change = 'Due Jan 3, 2026 → Jan 5, 2026';
  expect(await screen.findByText(change)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(await screen.findByText('History unavailable.')).toBeVisible();
  expect(screen.queryByText(change)).not.toBeInTheDocument();
  expect(history.mock.calls[0][5].aborted).toBe(true);
  expect(history).toHaveBeenLastCalledWith(
    'priority=high',
    'walk',
    '2026-01-01',
    '2026-01-31',
    2,
    expect.any(AbortSignal),
  );
});
