const authForm = document.querySelector(".auth-form");
const authMessage = document.getElementById("authMessage");
const authSubmit = document.getElementById("authSubmit");
const authBack = document.getElementById("authBack");
const isSignup = authForm.id === "signupForm";
const steps = [...authForm.querySelectorAll(".auth-step")];
const progress = [...document.querySelectorAll(".auth-progress li")];
const passwordField = authForm.elements.namedItem("password");
const submitLabels = isSignup ? ["Continue", "Continue", "Create account"] : ["Continue", "Log in"];
const finderReturnPath = "/index.html#question-finder";
let activeStep = 0;
let submitting = false;

function validatedReturnPath() {
  const returnTo = new URLSearchParams(window.location.search).get("returnTo");
  if (!returnTo) return "";
  try {
    const destination = new URL(returnTo, window.location.origin);
    if (destination.origin === window.location.origin && !destination.username && !destination.password &&
        ["/", "/index.html"].includes(destination.pathname) && !destination.search &&
        destination.hash === "#question-finder") {
      return finderReturnPath;
    }
  } catch {}
  return "";
}

const returnPath = validatedReturnPath();
if (returnPath) {
  const switchLink = document.querySelector(".auth-switch a");
  switchLink.search = new URLSearchParams({ returnTo: returnPath }).toString();
}

authBack.addEventListener("click", () => showStep(activeStep - 1));
authForm.addEventListener("submit", handleSubmit);
authForm.addEventListener("input", () => {
  if (!submitting && authMessage.classList.contains("is-error")) setMessage("");
});
document.getElementById("passwordVisibility").addEventListener("click", togglePasswordVisibility);
if (isSignup) passwordField.addEventListener("input", () => updatePasswordRules(passwordField.value));

function showStep(index) {
  activeStep = index;
  steps.forEach((step, position) => {
    step.hidden = position !== index;
    step.disabled = position !== index;
    progress[position].toggleAttribute("data-complete", position < index);
    if (position === index) progress[position].setAttribute("aria-current", "step");
    else progress[position].removeAttribute("aria-current");
  });
  authBack.hidden = index === 0;
  authSubmit.textContent = submitLabels[index];
  setMessage("");
  if (isSignup && index === steps.length - 1) updatePasswordRules(passwordField.value);
  steps[index].querySelector("input").focus();
}

async function handleSubmit(event) {
  event.preventDefault();
  if (submitting) return;

  const email = authForm.elements.namedItem("email").value.trim();
  if (activeStep === 0 && !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(email)) {
    setMessage("Enter a valid email address.", true);
    return;
  }
  if (isSignup && activeStep === 1) {
    for (const name of ["firstName", "lastName"]) {
      const field = authForm.elements.namedItem(name);
      if (!field.value.trim()) {
        setMessage("Enter both first name and last name.", true);
        field.focus();
        return;
      }
    }
  }
  if (activeStep < steps.length - 1) {
    showStep(activeStep + 1);
    return;
  }

  const password = passwordField.value;
  if (isSignup && !Object.values(passwordRequirements(password)).every(Boolean)) {
    setMessage("Use at least 8 characters, including a letter and a number.", true);
    passwordField.focus();
    return;
  }

  const payload = { email, password };
  if (isSignup) {
    payload.firstName = authForm.elements.namedItem("firstName").value.trim();
    payload.lastName = authForm.elements.namedItem("lastName").value.trim();
  }

  setBusy(true);
  setMessage(isSignup ? "Creating your account…" : "Logging in…");
  let response;
  let result;
  try {
    response = await fetch(isSignup ? "/api/auth/signup" : "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (response.ok) result = await response.json();
  } catch {
    setBusy(false);
    setMessage("Could not reach PaperLens. Check your connection and try again.", true);
    return;
  }
  if (!response.ok || !result?.ok || !result.user) {
    setBusy(false);
    setMessage(authErrorMessage(response.ok ? 500 : response.status), true);
    return;
  }
  try { localStorage.setItem("paperlensSessionChangedV1", String(Date.now())); } catch {}
  window.location.replace(returnPath || "/index.html");
}

function authErrorMessage(status) {
  if (status === 429) return "Too many attempts. Wait a moment and try again.";
  if (status >= 500) return "PaperLens is temporarily unavailable. Try again in a moment.";
  return isSignup
    ? "Could not create your account. Check your details, or log in if you already have an account."
    : "Could not log in. Check your email and password and try again.";
}

function setBusy(busy) {
  submitting = busy;
  authSubmit.disabled = busy;
  authBack.disabled = busy;
  passwordField.readOnly = busy;
  authForm.setAttribute("aria-busy", String(busy));
  if (!busy && document.activeElement === document.body) authSubmit.focus();
}

function setMessage(message, isError = false) {
  authMessage.textContent = message;
  authMessage.classList.toggle("is-error", isError);
}

function togglePasswordVisibility(event) {
  const showing = passwordField.type === "password";
  passwordField.type = showing ? "text" : "password";
  event.currentTarget.textContent = showing ? "Hide" : "Show";
  event.currentTarget.setAttribute("aria-label", showing ? "Hide password" : "Show password");
}

function passwordRequirements(password) {
  return { length: password.length >= 8, letter: /[a-z]/i.test(password), number: /\d/.test(password) };
}

function updatePasswordRules(password) {
  const rules = passwordRequirements(password);
  document.querySelectorAll(".password-rule").forEach((rule) => {
    const state = rule.querySelector(".password-rule-state");
    const met = Boolean(rules[rule.dataset.rule]);
    rule.classList.toggle("is-met", met);
    rule.classList.toggle("is-unmet", Boolean(password) && !met);
    state.hidden = !password;
    state.textContent = password ? (met ? "met" : "needed") : "";
  });
}
