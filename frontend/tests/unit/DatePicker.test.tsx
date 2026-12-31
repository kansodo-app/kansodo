import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DatePicker from '../../src/shared/ui/DatePicker';
import { defaultPreferences } from '../../src/shared/contracts';
import type { Preferences } from '../../src/shared/contracts';

function Editor({
  weekStartsOn = defaultPreferences.week_starts_on,
}: {
  weekStartsOn?: Preferences['week_starts_on'];
}) {
  const [value, setValue] = useState('2026-02-15');
  return (
    <>
      <DatePicker
        value={value}
        onChange={setValue}
        preferences={{
          ...defaultPreferences,
          week_starts_on: weekStartsOn,
          date_format: 'DD/MM/YYYY',
        }}
      />
      <output aria-label="Saved date">{value}</output>
    </>
  );
}

it('aligns the calendar grid for every supported week start', async () => {
  const user = userEvent.setup();
  // February 2026 starts on Sunday. Other week starts include days from January.
  for (const [weekStartsOn, firstDate] of [
    ['sunday', '01/02/2026'],
    ['monday', '26/01/2026'],
    ['tuesday', '27/01/2026'],
    ['wednesday', '28/01/2026'],
    ['thursday', '29/01/2026'],
    ['friday', '30/01/2026'],
    ['saturday', '31/01/2026'],
  ] as const) {
    const view = render(<Editor weekStartsOn={weekStartsOn} />);
    await user.click(screen.getByRole('button', { name: 'Choose due date' }));
    const calendar = within(screen.getByRole('group', { name: 'Due date calendar' }));
    expect(calendar.getAllByRole('columnheader')[0]).toHaveAccessibleName(
      weekStartsOn[0].toUpperCase() + weekStartsOn.slice(1),
    );
    expect(calendar.getByRole('grid').querySelector('button')).toHaveAccessibleName(firstDate);
    view.unmount();
  }
});

it('tabs from the calendar grid to Clear date and then Today', async () => {
  const user = userEvent.setup();
  render(<Editor />);
  await user.click(screen.getByRole('button', { name: 'Choose due date' }));
  await user.tab();
  expect(screen.getByRole('button', { name: 'Clear date' })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Today' })).toHaveFocus();
});

it('selects dates with the keyboard, changes months, and clears the value', async () => {
  const user = userEvent.setup();
  render(<Editor />);
  expect(screen.getByLabelText(/Due date/)).toHaveValue('15/02/2026');
  await user.click(screen.getByRole('button', { name: 'Choose due date' }));
  const calendar = screen.getByRole('group', { name: 'Due date calendar' });
  expect(within(calendar).getAllByRole('columnheader')[0]).toHaveAccessibleName('Sunday');
  expect(within(calendar).getByRole('button', { name: '15/02/2026' })).toHaveFocus();
  await user.keyboard('{ArrowRight}{Enter}');
  expect(screen.getByLabelText(/Due date/)).toHaveValue('16/02/2026');
  expect(screen.getByLabelText('Saved date')).toHaveTextContent('2026-02-16');
  await user.click(screen.getByRole('button', { name: 'Choose due date' }));
  await user.click(screen.getByRole('button', { name: 'Next month' }));
  await user.click(screen.getByRole('button', { name: '15/03/2026' }));
  expect(screen.getByLabelText('Saved date')).toHaveTextContent('2026-03-15');
  await user.click(screen.getByRole('button', { name: 'Choose due date' }));
  await user.click(screen.getByRole('button', { name: 'Clear date' }));
  expect(screen.getByLabelText(/Due date/)).toHaveValue('');
  expect(screen.getByLabelText('Saved date')).toBeEmptyDOMElement();
});

it('validates typed dates and preserves the calendar date when formatted', async () => {
  const user = userEvent.setup();
  render(<Editor />);
  const input = screen.getByLabelText(/Due date/);
  await user.clear(input);
  await user.type(input, '31/02/2026');
  expect(input).toBeInvalid();
  expect(input).toHaveProperty('validationMessage', 'Enter a date like 31/01/2026.');
  await user.clear(input);
  await user.type(input, '28/02/2026');
  expect(input).toBeValid();
  expect(screen.getByLabelText('Saved date')).toHaveTextContent('2026-02-28');
  await user.click(screen.getByRole('button', { name: 'Choose due date' }));
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Choose due date' })).toHaveFocus();
});

it.each(['0001-01-01', '9999-12-31'])(
  'keeps the calendar inside the supported date range at %s',
  async (date) => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const preferences = { ...defaultPreferences, date_format: 'YYYY-MM-DD' as const };
    render(<DatePicker value={date} onChange={onChange} preferences={preferences} />);
    await user.click(screen.getByRole('button', { name: 'Choose due date' }));
    expect(
      screen.getByRole('button', {
        name: date.startsWith('0001') ? 'Previous month' : 'Next month',
      }),
    ).toBeDisabled();
    await user.keyboard(date.startsWith('0001') ? '{ArrowLeft}' : '{ArrowRight}');
    expect(screen.getByRole('grid')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: date })).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith(date);
  },
);

it('updates labels and week alignment when preferences change while open', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const { rerender } = render(
    <DatePicker value="2026-02-15" onChange={onChange} preferences={defaultPreferences} />,
  );
  await user.click(screen.getByRole('button', { name: 'Choose due date' }));
  for (const [date_format, label, firstDate] of [
    ['MMM D, YYYY', 'Feb 15, 2026', 'Jan 28, 2026'],
    ['MM/DD/YYYY', '02/15/2026', '01/28/2026'],
    ['DD/MM/YYYY', '15/02/2026', '28/01/2026'],
    ['YYYY-MM-DD', '2026-02-15', '2026-01-28'],
  ] as const) {
    rerender(
      <DatePicker
        value="2026-02-15"
        onChange={onChange}
        preferences={{
          ...defaultPreferences,
          date_format,
          week_starts_on: 'wednesday',
        }}
      />,
    );
    expect(screen.getByLabelText('Due date')).toHaveValue(label);
    expect(screen.getByRole('button', { name: label })).toHaveFocus();
    expect(screen.getAllByRole('columnheader')[0]).toHaveAccessibleName('Wednesday');
    expect(screen.getByRole('grid').querySelector('button')).toHaveAccessibleName(firstDate);
  }
  await user.keyboard('{Home}');
  expect(screen.getByRole('button', { name: '2026-02-11' })).toHaveFocus();
  await user.keyboard('{End}');
  expect(screen.getByRole('button', { name: '2026-02-17' })).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'Next month' }));
  expect(screen.getByRole('grid', { name: 'March 2026' })).toBeInTheDocument();
  await user.keyboard('{ArrowLeft}{Enter}');
  expect(onChange).toHaveBeenLastCalledWith('2026-02-28');
});

it('uses the current timezone day when opening an empty picker and after timezone changes', async () => {
  const user = userEvent.setup();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T01:30:00Z'));
  try {
    const onChange = vi.fn();
    const { rerender } = render(
      <DatePicker
        value=""
        onChange={onChange}
        preferences={{
          ...defaultPreferences,
          timezone: 'America/Los_Angeles',
        }}
      />,
    );
    // The calendar must use the day at opening, rather than at mount time.
    vi.setSystemTime(new Date('2026-01-02T01:30:00Z'));
    await user.click(screen.getByRole('button', { name: 'Choose due date' }));
    expect(screen.getByRole('button', { name: 'Jan 1, 2026' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Jan 1, 2026' })).toHaveAttribute(
      'aria-current',
      'date',
    );
    rerender(
      <DatePicker
        value=""
        onChange={onChange}
        preferences={{
          ...defaultPreferences,
          timezone: 'Asia/Tokyo',
        }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Jan 2, 2026' })).toHaveAttribute(
      'aria-current',
      'date',
    );
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(onChange).toHaveBeenCalledWith('2026-01-02');
  } finally {
    vi.useRealTimers();
  }
});
