import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { formatTime, parseTime } from '../../src/shared/dates';
import TimePicker from '../../src/shared/ui/TimePicker';

it('round trips midnight, noon and arbitrary minutes without a timezone conversion', () => {
  for (const [value, label] of [
    ['00:00', '12:00 AM'],
    ['12:00', '12:00 PM'],
    ['23:57', '11:57 PM'],
  ]) {
    expect(formatTime(value, '12h')).toBe(label);
    expect(parseTime(label, '12h')).toBe(value);
    expect(parseTime(formatTime(value, '24h'), '24h')).toBe(value);
  }
  expect(parseTime('3:07pm', '12h')).toBe('15:07');
  expect(parseTime('3:07', '12h')).toBeNull();
  for (const invalid of ['24:00', '00:15 AM', '23:60', '13:00 PM']) {
    expect(parseTime(invalid, '24h')).toBeNull();
  }
});

it('accepts typed times, cancels unconfirmed changes and clears the time', async () => {
  const user = userEvent.setup();
  function Form() {
    const [time, setTime] = useState<string | null>(null);
    return (
      <form>
        <TimePicker value={time} onChange={setTime} format="12h" />
        <button>Submit</button>
      </form>
    );
  }
  render(<Form />);
  const input = screen.getByLabelText('Due time');
  const clock = screen.getByRole('button', { name: 'Choose due time' });
  await user.type(input, '25:30');
  await user.click(screen.getByText('Submit'));
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a time like 3:30 PM.');
  await user.clear(input);
  await user.type(input, '3:15pm');
  await user.click(clock);
  await user.click(screen.getByRole('button', { name: /Next minute/ }));
  await user.keyboard('{Escape}');
  expect(input).toHaveValue('3:15 PM');
  expect(clock).toHaveFocus();
  await user.click(clock);
  await user.click(screen.getByRole('button', { name: /Next period/ }));
  await user.click(screen.getByText('Done'));
  expect(input).toHaveValue('3:15 AM');
  await user.click(clock);
  await user.click(screen.getByText('Clear time'));
  expect(input).toHaveValue('');
});
