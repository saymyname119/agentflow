import type { Outcome, ReviewComparison } from './types';

export default function ReviewComparisonPanel({
  comparison,
  outcome,
}: {
  comparison: ReviewComparison;
  outcome: Outcome;
}) {
  const findingGroups = [
    { title: 'New findings', findings: comparison.new_findings },
    { title: 'Cleared findings', findings: comparison.cleared_findings },
  ];
  const context = comparison.context.map(({ label, before, after }) => {
    const isCommit = label === 'Head commit' || label === 'Base commit';
    return {
      label,
      before: isCommit ? before.slice(0, 12) : before,
      after: isCommit ? after.slice(0, 12) : after,
      full: isCommit ? `${before} → ${after}` : undefined,
    };
  });
  const hasEvidenceChanges = comparison.checks.length > 0 || context.length > 0;

  return (
    <section className="review-comparison" aria-labelledby="comparison-heading">
      <div className="content-heading">
        <h3 id="comparison-heading">What changed since the previous review?</h3>
        <strong>
          {comparison.previous_outcome} → {outcome}
        </strong>
      </div>
      {hasEvidenceChanges && (
        <dl className="comparison-evidence">
          {comparison.checks.map((check) => (
            <div key={JSON.stringify([check.name, check.app_id])}>
              <dt>
                {check.name} <small>GitHub app {check.app_id}</small>
              </dt>
              <dd>
                {check.before.join(', ') || 'Missing'} → {check.after.join(', ') || 'Missing'}
              </dd>
            </div>
          ))}
          {context.map(({ label, before, after, full }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd title={full}>
                {before} → {after}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {findingGroups
        .filter(({ findings }) => findings.length > 0)
        .map(({ title, findings }) => (
          <div className="comparison-findings" key={title}>
            <h4>{title}</h4>
            <ul>
              {findings.map((finding) => (
                <li key={JSON.stringify([finding.code, finding.severity, finding.message])}>
                  {finding.message}
                  {finding.paths.length > 0 && (
                    <ul>
                      {finding.paths.map((path) => (
                        <li key={path}>
                          <code>{path}</code>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      {!hasEvidenceChanges && findingGroups.every(({ findings }) => findings.length === 0) && (
        <p>The recorded CI states, review context, and findings match.</p>
      )}
    </section>
  );
}
