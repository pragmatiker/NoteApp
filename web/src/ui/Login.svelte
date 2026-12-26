<script lang="ts">
  import { app } from '../lib/app.svelte';

  let { heading }: { heading?: string } = $props();

  let password = $state('');
  let problem = $state('');
  let busy = $state(false);

  async function run(work: () => Promise<string | undefined>) {
    busy = true;
    problem = (await work()) ?? '';
    busy = false;
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    void run(() => app.signIn(password));
  }

  const retry = () =>
    run(async () => {
      await app.checkSession();
      return app.mode === 'unknown' ? 'Still no connection to your server.' : undefined;
    });
</script>

<form onsubmit={submit}>
  {#if heading}<h1>{heading}</h1>{/if}
  {#if app.mode === 'password'}
    <label for="password">Password</label>
    <!-- svelte-ignore a11y_autofocus -->
    <input
      id="password"
      type="password"
      autocomplete="current-password"
      required
      autofocus
      bind:value={password}
      aria-describedby="problem"
    />
    <p id="problem" class="problem" role="alert">{problem}</p>
    <button class="button primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
  {:else if app.mode === 'proxy'}
    {#if app.wrongUser}
      <p role="alert">
        You are signed in as “{app.wrongUser}”, who may not open these notes. Sign out at your login provider, then sign in
        with the right account.
      </p>
    {:else}
      <p>Your login provider handles sign-in for this app.</p>
    {/if}
    <!-- A full page load, so that the proxy can show its login page. -->
    <a class="button primary" href="/api/signin">Sign in</a>
  {:else}
    <p>The first sign-in needs a connection to your server.</p>
    <p class="problem" role="alert">{problem}</p>
    <button type="button" class="button primary" disabled={busy} onclick={retry}>Try again</button>
  {/if}
</form>

<style>
  form {
    display: grid;
    width: min(340px, 100%);
    margin: auto;
    padding: 24px;
  }
  h1 {
    margin-bottom: 24px;
    font-size: 1.75rem;
  }
  label {
    margin-bottom: 6px;
    font-weight: 600;
  }
  input {
    min-height: 46px;
    padding: 0 12px;
    background: var(--card);
    border: 1px solid var(--soft);
    border-radius: 10px;
  }
  p {
    margin-bottom: 14px;
  }
  .problem {
    min-height: 1.45em;
    margin: 6px 0 10px;
    color: var(--danger);
  }
  a {
    display: grid;
    place-items: center;
    text-decoration: none;
  }
</style>
