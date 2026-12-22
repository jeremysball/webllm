function issueKey(issue) {
  return JSON.stringify([issue?.code, issue?.id, issue?.message]);
}

export function acceptedStructuralReport(report, exitCode, authorization) {
  const phases = report?.phases;
  const gate = phases?.A;
  if (report?.schemaVersion !== 1 || phases?.release?.status !== 'pass' ||
      phases?.baseline?.status !== 'pass' || !Array.isArray(gate?.evidence?.issues)) {
    return false;
  }
  const {ok, issues} = gate.evidence;
  if (exitCode === 0 && report.status === 'static-passed' &&
      gate.status === 'pass' && ok === true && issues.length === 0) {
    return authorization === null;
  }
  if (exitCode !== 1 || report.status !== 'blocked' || report.error ||
      gate.status !== 'fail' || ok !== false || !issues.length ||
      issues.length !== authorization?.length ||
      gate.error !== `Gate A reported ${issues.length} structural issue(s)`) {
    return false;
  }
  const observed = new Set(issues.map(issueKey));
  return observed.size === issues.length && authorization.every(issue =>
    observed.has(issueKey(issue)));
}
