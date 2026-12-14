import { LitElement, css, html } from 'lit';
import type { TemplateResult } from 'lit';
import type { VerifiedEvidence } from './verified-options.ts';

// Compact "Verified" chip shown only when the reviewed registry holds
// evidence matching the exact active configuration. Renders nothing
// otherwise. The picker variant also exposes the evidence details;
// the header variant is chip-only because it sits inside a button.
export class VerifiedBadge extends LitElement {
  static override styles = css`
    :host { display: inline-flex; align-items: center; }
    :host(:not([data-verified])) { display: none; }
    .badge {
      border: 1px solid var(--line, currentColor);
      border-radius: 999px;
      padding: .05rem .45rem;
      color: var(--text, inherit);
      font: 600 .6875rem/1.5 var(--mono, monospace);
      letter-spacing: .04em;
      text-transform: uppercase;
      white-space: nowrap;
    }
    details { margin-top: .375rem; font-size: .8125rem; }
    summary { cursor: pointer; color: var(--muted, inherit); }
    dl { display: grid; gap: .25rem; margin: .5rem 0 0; }
    dl div { display: grid; gap: .1rem; }
    dt { color: var(--muted, inherit); }
    dd { margin: 0; overflow-wrap: anywhere; }
    ul { margin: .25rem 0 0; padding-inline-start: 1.25rem; }
    li { overflow-wrap: anywhere; }
    code { overflow-wrap: anywhere; }
  `;

  static override properties = {
    evidence: { attribute: false },
    details: { type: Boolean },
  };

  declare evidence: VerifiedEvidence | undefined;
  declare details: boolean | undefined;

  protected override updated(): void {
    this.toggleAttribute('data-verified', this.evidence !== undefined);
  }

  protected override render(): TemplateResult {
    const evidence = this.evidence;
    if (!evidence) return html``;
    const { identity, performance } = evidence;
    const badge = html`<span class="badge" role="img"
      aria-label="Verified inference configuration">Verified</span>`;
    if (!this.details) return badge;
    const row = (label: string, value: string): TemplateResult => html`
      <div><dt>${label}</dt><dd>${value}</dd></div>`;
    const sampler = identity.sampler;
    return html`
      ${badge}
      <details>
        <summary>Verification evidence</summary>
        <dl>
          ${row('Model', `${identity.repo}@${identity.revision}`)}
          ${row('Artifact SHA-256', identity.artifactSha256)}
          ${row('Chat template SHA-256', identity.templateSha256)}
          ${row('Quantization', identity.quantization)}
          ${row('Runtime',
            `${identity.runtimeName} ${identity.runtimeVersion}`)}
          ${row('Backend',
            `${identity.backend} (${identity.deviceClass})`)}
          ${row('Task',
            `${identity.task} · ${String(identity.contextTokens)} tokens`)}
          ${row('Sampler',
            `temp ${String(sampler.temp)} · ` +
            `top_p ${String(sampler.top_p)} · ` +
            `max_tokens ${String(sampler.max_tokens)} · ` +
            `seed ${String(sampler.seed)}`)}
          ${row('Thinking mode', identity.thinkingMode)}
          ${row('Verification protocol',
            evidence.protocol.name + ' ' +
            evidence.protocol.sha256 + ' ' +
            evidence.protocol.methodSha256)}
          ${row('Valid until', evidence.validUntil)}
          ${row('Performance origin',
            performance.origin === 'local'
              ? 'Measured on this device'
              : 'Reference measurement')}
          ${row('Measured on', performance.deviceClass)}
          ${row('Time to first token',
            `${String(performance.ttftMs)} ms ` +
            `(target at most ` +
            `${String(performance.thresholds.maxTtftMs)} ms)`)}
          ${row('Prompt rate',
            `${String(performance.promptTokensPerSecond)} tokens/s ` +
            `(target at least ` +
            `${String(performance.thresholds.minPromptTokensPerSecond)} ` +
            `tokens/s)`)}
          ${row('Decode rate',
            `${String(performance.decodeTokensPerSecond)} tokens/s ` +
            `(target at least ` +
            `${String(performance.thresholds.minDecodeTokensPerSecond)} ` +
            `tokens/s)`)}
          ${row('Stability runs',
            `${String(performance.stabilityRuns)} ` +
            `(target at least ` +
            `${String(performance.thresholds.minStabilityRuns)})`)}
        </dl>
        <ul>
          ${evidence.references.map(({ kind, uri, sha256, recordedAt }) =>
            html`<li>${kind}: ${uri} — <code>${sha256}</code>
              (recorded ${recordedAt})</li>`)}
          <li>${performance.reference.kind}:
            ${performance.reference.uri} —
            <code>${performance.reference.sha256}</code>
            (recorded ${performance.reference.recordedAt})</li>
        </ul>
      </details>
    `;
  }
}

if (!customElements.get('verified-badge')) {
  customElements.define('verified-badge', VerifiedBadge);
}
