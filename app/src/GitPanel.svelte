<script lang="ts">
  import type { FileChange, RepoRef, RepoStatus } from "./lib/gitClient.ts";
  import { committable, friendlyLabel, type BranchInfo, type ChangeKind } from "./lib/gitModel.ts";
  import type { GitSession } from "./lib/gitSession.svelte.ts";

  interface Props {
    git: GitSession;
    /** chapter/section title by slug, for friendly file names */
    title: (slug: string) => string | undefined;
    /** saves pending edits; false when something could not be written */
    flush: () => Promise<boolean>;
    /** the book's repo was pulled: reload what is open from disk (awaited while the editors are locked) */
    onpulled: () => Promise<void>;
    /** runs fn with the editors read-only, unlocking on every exit path */
    lock: <T>(fn: () => Promise<T>) => Promise<T>;
    onclose: () => void;
  }
  let { git, title, flush, onpulled, lock, onclose }: Props = $props();

  const LETTER: Record<ChangeKind, string> = {
    modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "?", conflicted: "U", typechange: "T",
  };

  let activeLabel: string | null = $state(null);
  let repo: RepoRef | undefined = $derived(git.repos.find((r) => r.label === activeLabel) ?? git.repos[0]);
  let status: RepoStatus | undefined = $derived(repo ? git.statuses[repo.label] : undefined);
  let isMain = $derived(!!repo && repo === git.repos[0]);
  /** changes the user unticked (by key), so changes that appear after a refresh start ticked */
  let unchecked: Record<string, true> = $state({});
  let message = $state("");
  let diffKey: string | null = $state(null);
  let diffText = $state("");
  let diffLoading = $state(false);
  /** true from the Commit click until git is done (covers the flush, before git.busy is set) */
  let committing = $state(false);

  const keyOf = (c: FileChange) => `${c.origPath ?? ""}\u0000${c.path}`;
  const strip = (p: string) => (repo && p.startsWith(repo.prefix) ? p.slice(repo.prefix.length) : p);
  const label = (bookPath: string) => friendlyLabel(bookPath, title) ?? bookPath;

  /** rows that can be ticked: conflicted files (resolve in the terminal) and nested repos never are */
  let selectable = $derived(status ? status.changes.filter(committable) : []);
  let picked = $derived(selectable.filter((c) => !unchecked[keyOf(c)]));
  let allChecked = $derived(selectable.length > 0 && picked.length === selectable.length);
  let conflicts = $derived(status ? status.changes.filter((c) => c.kind === "conflicted").length : 0);
  let operation = $derived(status?.operation ?? null);
  let repoBusy = $derived(git.busy !== null || committing);
  let canCommit = $derived(!!repo && picked.length > 0 && message.trim().length > 0 && !operation && !repoBusy);

  function selectRepo(l: string) {
    if (l === repo?.label) return;
    activeLabel = l;
    unchecked = {};
    diffKey = null;
    diffText = "";
  }

  function toggle(c: FileChange) {
    const k = keyOf(c);
    if (unchecked[k]) { const { [k]: _, ...rest } = unchecked; unchecked = rest; }
    else unchecked = { ...unchecked, [k]: true };
  }

  function toggleAll() {
    if (!status) return;
    unchecked = allChecked ? Object.fromEntries(selectable.map((c) => [keyOf(c), true as const])) : {};
  }

  async function showDiff(c: FileChange) {
    const k = keyOf(c);
    if (diffKey === k) { diffKey = null; diffText = ""; diffLoading = false; return; }
    const r = repo;
    if (!r) return;
    diffKey = k;
    diffText = "";
    diffLoading = true;
    const text = await git.diff(r, c);
    if (diffKey !== k) return; // another row was clicked meanwhile
    diffText = text || "No differences.";
    diffLoading = false;
  }

  function branchLine(b: BranchInfo): string {
    if (b.detached) return `detached HEAD${b.oid ? ` at ${b.oid.slice(0, 7)}` : ""}`;
    const head = b.head ?? "(unknown branch)";
    if (b.oid === null) return `${head}: no commits yet`;
    if (!b.upstream) return `${head} (no upstream)`;
    return `${head} \u2191${b.ahead} \u2193${b.behind} \u2192 ${b.upstream}`;
  }

  async function commit() {
    const r = repo;
    if (!r || !canCommit) return;
    committing = true;
    try {
      // Save what was typed in the last moments (autosave is debounced) so it is part of the commit.
      if (!(await flush())) {
        git.lastMessage = { ok: false, message: "Could not save your latest edits, so nothing was committed. Fix the save problem first." };
        return;
      }
      const res = await git.commit(r, picked, message);
      if (res.ok) {
        message = "";
        unchecked = {};
        diffKey = null;
        diffText = "";
      }
    } catch (e) {
      git.lastMessage = { ok: false, message: `Commit failed: ${e instanceof Error ? e.message : e}` };
    } finally {
      committing = false;
    }
  }

  async function pull() {
    const r = repo;
    if (!r || repoBusy) return;
    if (r !== git.repos[0]) { await git.pull(r); return; } // build/<edition> repos hold no open editor files
    try {
      // Locked before the flush and until the reload is done, so no buffer can change and be saved over pulled files.
      await lock(async () => {
        if (!(await flush())) {
          git.lastMessage = { ok: false, message: "Could not save your latest edits, so nothing was pulled. Fix the save problem first." };
          return;
        }
        const res = await git.pull(r);
        if (res.ok) await onpulled();
      });
    } catch (e) {
      git.lastMessage = { ok: false, message: `Pull failed: ${e instanceof Error ? e.message : e}` };
    }
  }

  async function push() {
    const r = repo;
    if (r && !repoBusy) await git.push(r);
  }
</script>

<section class="vpanel" aria-label="Git">
  <div class="vhead">
    <strong>Git</strong>
    <span class="muted">{git.refreshing ? "refreshing..." : repoBusy ? "working..." : ""}</span>
    <span class="spacer"></span>
    <button class="small" onclick={() => void git.refresh()} disabled={!git.repos.length || git.refreshing}>Refresh</button>
    <button class="small" onclick={onclose} aria-label="Close git panel">Close</button>
  </div>
  <div class="gbody">
    {#if !git.available}
      <p class="muted gnote">Git was not found; set its path in Settings.</p>
    {:else if !git.repos.length || !repo}
      <p class="muted gnote">This book is not in a git repository.</p>
    {:else}
      {#if git.repos.length > 1}
        <div class="gtabs" role="tablist">
          {#each git.repos as r (r.label)}
            {@const s = git.statuses[r.label]}
            <button class="small" role="tab" aria-selected={r === repo} class:active={r === repo} onclick={() => selectRepo(r.label)}>
              {r.label}{#if s && s.changes.length + s.hidden > 0} ({s.changes.length + s.hidden}){/if}
            </button>
          {/each}
        </div>
      {/if}

      {#if git.lastMessage}
        <p class="gnote" class:err={!git.lastMessage.ok} role={git.lastMessage.ok ? "status" : "alert"}>
          {git.lastMessage.message}
          <button class="small" onclick={() => git.clearMessage()}>Dismiss</button>
        </p>
      {/if}

      {#if !status}
        <p class="muted gnote">{git.refreshing ? "Reading status..." : "No status yet."}</p>
      {:else}
        <p class="gnote"><code>{branchLine(status.branch)}</code></p>
        {#if operation}
          <p class="gnote warnt">A {operation} is in progress. Finish or abort it in the terminal; commit and pull are disabled until then.</p>
        {/if}
        {#if status.outside > 0}
          <p class="muted gnote">{status.outside} {status.outside === 1 ? "change" : "changes"} outside this book (not listed)</p>
        {/if}
        {#if isMain}
          {#each status.trackedNested as d}
            <p class="gnote warnt">The main repo tracks files in {d}, which is its own repo.</p>
          {/each}
        {/if}
        {#each status.embeddedRepos ?? [] as d}
          <p class="muted gnote">{d}/ is a separate repository (not listed).</p>
        {/each}
        {#if conflicts > 0}
          <p class="gnote warnt">{conflicts === 1 ? "A file has" : `${conflicts} files have`} a merge conflict (U). Resolve {conflicts === 1 ? "it" : "them"} in the terminal; conflicted files cannot be committed here.</p>
        {/if}
        {#if repo.prefix}
          <p class="muted gnote">Push, pull and history act on the whole repository.</p>
        {/if}

        <ul class="vlist glist">
          {#if status.changes.length}
            <li class="ghead">
              <label><input type="checkbox" checked={allChecked} disabled={!selectable.length} onchange={toggleAll} /> {picked.length} of {status.changes.length + status.hidden} selected</label>
            </li>
          {/if}
          {#each status.changes as c (keyOf(c))}
            {@const k = keyOf(c)}
            {@const ok = committable(c)}
            <li class="grow" class:open={diffKey === k}>
              <input type="checkbox" checked={ok && !unchecked[k]} disabled={!ok} onchange={() => toggle(c)}
                aria-label={ok ? `Include ${c.bookPath}` : `${c.bookPath} is conflicted; resolve it in the terminal`}
                title={ok ? undefined : "Conflicted: resolve it in the terminal"} />
              <span class="lvl gkind {c.kind}" title={c.kind}>{LETTER[c.kind]}</span>
              <button class="glink msg" title={c.origPath ? `${c.origPath} \u2192 ${c.path}` : c.path} onclick={() => void showDiff(c)}>
                {#if c.origPath}{label(strip(c.origPath))} &rarr; {/if}{label(c.bookPath)}
              </button>
            </li>
            {#if diffKey === k}
              <li class="gdiff"><pre>{diffLoading ? "Loading diff..." : diffText}</pre></li>
            {/if}
          {:else}
            <li class="muted">No changes.</li>
          {/each}
          {#if status.hidden > 0}
            <li class="muted">+{status.hidden} more</li>
          {/if}
        </ul>

        <div class="gcommit">
          <textarea bind:value={message} rows="2" placeholder="Commit message" aria-label="Commit message"></textarea>
          <div class="gactions">
            <button class="small primary" onclick={commit} disabled={!canCommit}>{git.busy === repo.label ? "Working..." : "Commit"}</button>
            <span class="spacer"></span>
            <button class="small" onclick={push} disabled={repoBusy}>Push</button>
            <button class="small" onclick={pull} disabled={repoBusy || !!operation}>Pull</button>
          </div>
        </div>

        <h4 class="gsub">Recent commits</h4>
        <ul class="vlist glog">
          {#each git.logs[repo.label] ?? [] as cm (cm.hash)}
            <li><code class="where" title={cm.hash}>{cm.short}</code><span class="msg">{cm.subject}</span><span class="muted where">{cm.author}, {cm.date.slice(0, 10)}</span></li>
          {:else}
            <li class="muted">No commits yet.</li>
          {/each}
        </ul>
      {/if}
    {/if}
  </div>
</section>
