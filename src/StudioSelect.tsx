import { useId } from 'react';
import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';

type StudioSelectProps = {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onValueChange: (value: string) => void;
};

export function StudioSelect({ label, value, options, onValueChange }: StudioSelectProps) {
  const fieldId = useId();

  return <div className="studio-select-field">
    <label htmlFor={fieldId}>{label}</label>
    <Select.Root value={value} onValueChange={onValueChange}>
      <Select.Trigger id={fieldId} className="studio-select-trigger" aria-label={label}>
        <Select.Value placeholder="请选择" />
        <Select.Icon className="studio-select-icon"><ChevronDown size={17} /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content className="studio-select-menu" position="popper" side="bottom" align="start" sideOffset={6} collisionPadding={12}>
          <Select.ScrollUpButton className="studio-select-scroll"><ChevronUp size={16} /></Select.ScrollUpButton>
          <Select.Viewport className="studio-select-options">
            {options.map((option) => <Select.Item key={option.value} value={option.value} className="studio-select-option">
              <Select.ItemText>{option.label}</Select.ItemText>
              <Select.ItemIndicator className="studio-select-check"><Check size={16} /></Select.ItemIndicator>
            </Select.Item>)}
          </Select.Viewport>
          <Select.ScrollDownButton className="studio-select-scroll"><ChevronDown size={16} /></Select.ScrollDownButton>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  </div>;
}