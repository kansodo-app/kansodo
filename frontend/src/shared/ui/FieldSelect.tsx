import { useLayoutEffect, useRef, type ComponentPropsWithRef } from 'react';

// A native select cannot wrap its closed value. Keep it in charge of the menu,
// focus and accessibility, and let a second grid item size the field to its text.
export default function FieldSelect(props: ComponentPropsWithRef<'select'>) {
  const value = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const display = value.current!;
    const select = display.previousElementSibling as HTMLSelectElement;
    display.dataset.value = select.selectedOptions[0]?.label ?? '';
  });

  return (
    <span className="field-select">
      <select {...props} />
      <span ref={value} className="field-value" aria-hidden="true" />
    </span>
  );
}
