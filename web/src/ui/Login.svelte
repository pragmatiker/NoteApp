<script lang="ts">
  import { app } from '../lib/app.svelte';

  let password = $state('');
  let problem = $state<string>();
  let busy = $state(false);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    problem = await app.signIn(password);
    busy = false;
  }
</script>

<form onsubmit={submit}>
  <h1>Notes</h1>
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
  <p id="problem" role="alert">{problem ?? ''}</p>
  <button class="button primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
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
    min-height: 1.45em;
    margin: 6px 0 10px;
    color: var(--danger);
  }
</style>
