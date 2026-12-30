import type { Finding } from './types';

const prompts: Record<string, string> = {
  sensitive_paths: 'I inspected the protected files and considered the impact of these changes.',
  test_gap: 'I verified how the changed code is tested despite the missing test match.',
  large_change: 'I reviewed the full scope of this change across the affected files.',
  test_removal: 'I checked what the removed tests covered and how that behavior is verified now.',
  test_rename: 'I checked that CI still discovers and runs the renamed tests.',
  missing_patch: 'I inspected the omitted changes outside the preview.',
  risky_operation: 'I checked the inputs, permissions and effects of the flagged operations.',
  source_rename: 'I checked both the old and new locations of the renamed code.',
};

export default function RiskChecklist({
  findings,
  checked,
  onChange,
}: {
  findings: Finding[];
  checked: string[];
  onChange: (codes: string[]) => void;
}) {
  return (
    <fieldset className="risk-checklist">
      <legend>
        Confirm what you reviewed ({checked.length}/{findings.length})
      </legend>
      {findings.map(({ code, message, paths }) => (
        <label key={code}>
          <input
            type="checkbox"
            required
            checked={checked.includes(code)}
            onChange={(e) =>
              onChange(e.target.checked ? [...checked, code] : checked.filter((c) => c !== code))
            }
          />
          <span>
            {prompts[code] ?? message}
            {paths.length > 0 && (
              <small>
                {paths.slice(0, 2).join(', ')}
                {paths.length > 2 && ` and ${paths.length - 2} more`}
              </small>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
