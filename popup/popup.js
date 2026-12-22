const api = typeof browser !== "undefined" ? browser : chrome;

const DEFAULTS = {
  youtubeShorts: true,
  tiktok: true,
  instagram: true,
  instagramFeed: false,
};

const OPT_DEFAULTS = { igPhotoMode: "dwell", igPhotoSeconds: 4 };

const checkboxes = Array.from(document.querySelectorAll('input[type="checkbox"]'));
const photoModeRadios = Array.from(document.querySelectorAll('input[name="igPhotoMode"]'));
const secondsInput = document.getElementById("igPhotoSeconds");
const feedToggle = document.getElementById("instagramFeed");
const feedOptions = document.getElementById("feedPhotoOptions");

function clampSeconds(n) {
  n = Number(n);
  if (!Number.isFinite(n)) return OPT_DEFAULTS.igPhotoSeconds;
  return Math.min(30, Math.max(1, Math.round(n)));
}

function renderSites(sites) {
  const prefs = { ...DEFAULTS, ...sites };
  for (const cb of checkboxes) {
    cb.checked = prefs[cb.dataset.key] !== false;
  }
  syncFeedOptionsState();
}

function renderOptions(opts) {
  const o = { ...OPT_DEFAULTS, ...opts };
  for (const r of photoModeRadios) r.checked = r.value === o.igPhotoMode;
  secondsInput.value = clampSeconds(o.igPhotoSeconds);
  secondsInput.disabled = o.igPhotoMode !== "dwell";
}

// Dim the photo options when the feed module is off.
function syncFeedOptionsState() {
  feedOptions.classList.toggle("disabled", !feedToggle.checked);
}

function updateSites(mutate) {
  api.storage.local.get("sites", (res) => {
    const sites = { ...DEFAULTS, ...((res && res.sites) || {}) };
    mutate(sites);
    api.storage.local.set({ sites });
  });
}

function updateOptions(mutate) {
  api.storage.local.get("options", (res) => {
    const options = { ...OPT_DEFAULTS, ...((res && res.options) || {}) };
    mutate(options);
    api.storage.local.set({ options });
  });
}

// Initial load.
api.storage.local.get(["sites", "options"], (res) => {
  renderSites((res && res.sites) || {});
  renderOptions((res && res.options) || {});
});

for (const cb of checkboxes) {
  cb.addEventListener("change", () => {
    updateSites((sites) => {
      sites[cb.dataset.key] = cb.checked;
    });
    if (cb === feedToggle) syncFeedOptionsState();
  });
}

for (const radio of photoModeRadios) {
  radio.addEventListener("change", () => {
    if (!radio.checked) return;
    secondsInput.disabled = radio.value !== "dwell";
    updateOptions((options) => {
      options.igPhotoMode = radio.value;
    });
  });
}

secondsInput.addEventListener("change", () => {
  const secs = clampSeconds(secondsInput.value);
  secondsInput.value = secs;
  // Editing the duration implies the dwell behaviour.
  const dwell = photoModeRadios.find((r) => r.value === "dwell");
  if (dwell) dwell.checked = true;
  secondsInput.disabled = false;
  updateOptions((options) => {
    options.igPhotoMode = "dwell";
    options.igPhotoSeconds = secs;
  });
});
