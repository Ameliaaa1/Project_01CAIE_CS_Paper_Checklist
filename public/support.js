(() => {
  const panel = document.querySelector("[data-support]");
  panel.insertAdjacentHTML("beforeend", `
    <form class="support-form" method="post">
      <label>Help with
        <select name="category">
          <option value="recovery">Account recovery</option>
          <option value="signup">Sign-up</option>
          <option value="access_code">Access codes</option>
        </select>
      </label>
      <label>Contact email
        <input name="contactEmail" type="email" maxlength="254" autocomplete="off" required />
      </label>
      <p>Choose an inbox you can check for a reply. We save only this email and category for manual review. No automatic reset email is sent.</p>
      <p><strong>Never share passwords, full access codes, verification codes or sign-in links.</strong></p>
      <button type="submit">Request support</button>
    </form>
    <p role="status" tabindex="-1"></p>`);
  const form = panel.querySelector("form");
  const { category, contactEmail } = form.elements;
  const button = form.querySelector("button");
  const status = panel.querySelector('[role="status"]');
  let submission = 0;
  category.value = panel.dataset.support;
  panel.addEventListener("toggle", () => {
    if (panel.open) return;
    submission++;
    category.value = panel.dataset.support;
    contactEmail.value = status.textContent = "";
    form.hidden = button.disabled = false;
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (button.disabled || form.hidden) return;
    const current = ++submission;
    button.disabled = true;
    status.textContent = "Saving request…";
    try {
      const response = await fetch("/api/support-requests", {
        method: "POST", credentials: "omit", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: category.value, contactEmail: contactEmail.value.trim() })
      });
      const { reference } = await response.json();
      if (current !== submission) return;
      if (response.status !== 201 || !reference) {
        status.textContent = response.status === 429 ? "Too many requests. Try again in a minute."
          : response.status === 400 ? "Check your contact email." : "Request unavailable. Please try again later.";
        return;
      }
      contactEmail.value = "";
      form.hidden = true;
      status.textContent = "Saved for manual review. Keep your reference number " + reference;
      status.focus();
    } catch {
      if (current === submission) status.textContent = "Couldn’t confirm your request. Check your connection and try again.";
    } finally {
      if (current === submission) button.disabled = false;
    }
  });
})();
