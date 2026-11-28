<script lang="ts">
  import { badgeText, jumpTarget, sortIssues, type Issue, type JumpTarget } from "./lib/validation.ts";

  interface Props {
    issues: Issue[];
    validated: boolean;
    validating: boolean;
    /** chapter folder names currently in the tree (issues in other folders cannot be opened) */
    slugs: string[];
    onjump: (t: JumpTarget) => void;
    onrerun: () => void;
    onclose: () => void;
  }
  let { issues, validated, validating, slugs, onjump, onrerun, onclose }: Props = $props();
  let sorted = $derived(sortIssues(issues));
</script>

<section class="vpanel" aria-label="Validation">
  <div class="vhead">
    <strong>Validation</strong>
    <span class="muted">{validating ? "checking..." : validated ? badgeText(issues) : "not run yet"}</span>
    <span class="spacer"></span>
    <button class="small" onclick={onrerun} disabled={validating}>Re-run</button>
    <button class="small" onclick={onclose} aria-label="Close validation panel">Close</button>
  </div>
  <ul class="vlist">
    {#each sorted as issue}
      {@const t = jumpTarget(issue, slugs)}
      <li class={issue.level}>
        <span class="lvl">{issue.level === "error" ? "Error" : "Warning"}</span>
        <span class="msg">{issue.message}</span>
        {#if issue.file}<code class="where">{issue.file}</code>{/if}
        {#if t}<button class="small" onclick={() => onjump(t)}>{t.exercise ? "Open exercise" : "Open chapter"}</button>{/if}
      </li>
    {:else}
      <li class="muted">{validated ? "No problems found." : "Waiting for the first validation run."}</li>
    {/each}
  </ul>
</section>
