const form = document.getElementById("loginForm");
const usernameInput = document.getElementById("username");
const passwordInput = document.getElementById("password");
const message = document.getElementById("loginMessage");
const submitButton = document.getElementById("loginSubmit");
const togglePassword = document.getElementById("togglePassword");

if (sessionStorage.getItem("localRagAccessToken")) {
  window.location.replace("/");
}

if (new URLSearchParams(window.location.search).has("expired")) {
  message.textContent = "Your session expired. Please sign in again.";
  message.hidden = false;
}

togglePassword.addEventListener("click", () => {
  const show = passwordInput.type === "password";
  passwordInput.type = show ? "text" : "password";
  togglePassword.textContent = show ? "Hide" : "Show";
  togglePassword.setAttribute("aria-label", show ? "Hide password" : "Show password");
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  message.hidden = true;
  if (!usernameInput.value.trim() || !passwordInput.value) {
    message.textContent = "Enter both your username and password.";
    message.hidden = false;
    return;
  }

  submitButton.disabled = true;
  submitButton.querySelector("span").textContent = "Signing in…";
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: usernameInput.value.trim(), password: passwordInput.value }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.detail || "Sign in failed. Check your credentials.");
    sessionStorage.setItem("localRagAccessToken", payload.access_token);
    sessionStorage.setItem("localRagRole", payload.role);
    window.location.replace("/");
  } catch (error) {
    message.textContent = error.message || "Could not connect to Local RAG Studio. Try again.";
    message.hidden = false;
    submitButton.disabled = false;
    submitButton.querySelector("span").textContent = "Sign in";
  }
});
