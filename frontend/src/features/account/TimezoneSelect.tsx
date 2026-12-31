import SearchSelect from '../../shared/ui/SearchSelect';

const timezones = Intl.supportedValuesOf('timeZone');

export default function TimezoneSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <SearchSelect
      label="Timezone"
      listLabel="Timezones"
      value={value}
      onChange={onChange}
      options={[...new Set(['UTC', value, ...timezones])].map((zone) => ({
        value: zone,
        label: zone.replaceAll('_', ' '),
      }))}
    />
  );
}
