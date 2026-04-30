const form = document.getElementById("geo-form");
const scoreNode = document.getElementById("geo-score");
const summaryNode = document.getElementById("geo-summary");
const listNode = document.getElementById("geo-list");
const heroScoreNode = document.querySelector("[data-score-output]");
const domainNode = document.getElementById("geo-domain");
const priorityNode = document.getElementById("geo-priority");
const planGridNode = document.getElementById("plan-grid");
const formStatusNode = document.getElementById("form-status");
const categoryNodes = {
  metadata: document.getElementById("score-metadata"),
  structure: document.getElementById("score-structure"),
  schema: document.getElementById("score-schema"),
  trust: document.getElementById("score-trust"),
  speed: document.getElementById("score-speed")
};
const currentTitleNode = document.getElementById("current-title");
const proposedTitleNode = document.getElementById("proposed-title");
const currentMetaNode = document.getElementById("current-meta");
const proposedMetaNode = document.getElementById("proposed-meta");
const currentH1Node = document.getElementById("current-h1");
const proposedH1Node = document.getElementById("proposed-h1");
const faqSuggestionsNode = document.getElementById("faq-suggestions");
const faqHtmlOutputNode = document.getElementById("faq-html-output");
const schemaSuggestionsNode = document.getElementById("schema-suggestions");
const trustSuggestionsNode = document.getElementById("trust-suggestions");
const structureSuggestionsNode = document.getElementById("structure-suggestions");

function getDomainFromInput(url) {
  try {
    const normalized = url.startsWith("http") ? url : `https://${url}`;
    return new URL(normalized).hostname.replace("www.", "");
  } catch {
    return "dominio no valido";
  }
}

function renderPlan(plan) {
  planGridNode.innerHTML = plan
    .map(
      (item) => `
        <article class="plan-card">
          <p class="plan-phase">${item.phase}</p>
          <h3>${item.title}</h3>
          <p>${item.text}</p>
          <ul>
            ${item.steps.map((step) => `<li>${step}</li>`).join("")}
          </ul>
        </article>
      `
    )
    .join("");
}

function renderQuickWins(items) {
  listNode.innerHTML = items.map((item) => `<li>${item}</li>`).join("");
}

function setCategoryScores(scores) {
  categoryNodes.metadata.textContent = scores.metadata;
  categoryNodes.structure.textContent = scores.structure;
  categoryNodes.schema.textContent = scores.schema;
  categoryNodes.trust.textContent = scores.trust;
  categoryNodes.speed.textContent = scores.speed;
}

function renderSuggestionList(node, items, fallback) {
  const safeItems = items && items.length ? items : [fallback];
  node.innerHTML = safeItems.map((item) => `<li>${item}</li>`).join("");
}

function renderConcreteRecommendations(data) {
  currentTitleNode.textContent = `Actual: ${data.title.current}`;
  proposedTitleNode.textContent = `Propuesta: ${data.title.proposed}`;
  currentMetaNode.textContent = `Actual: ${data.metaDescription.current}`;
  proposedMetaNode.textContent = `Propuesta: ${data.metaDescription.proposed}`;
  currentH1Node.textContent = `Actual: ${data.h1.current}`;
  proposedH1Node.textContent = `Propuesta: ${data.h1.proposed}`;

  renderSuggestionList(
    faqSuggestionsNode,
    data.faqQuestions,
    "No hay preguntas sugeridas por ahora."
  );
  faqHtmlOutputNode.textContent = data.faqHtml || "<section class=\"faq-block\"></section>";
  renderSuggestionList(
    schemaSuggestionsNode,
    data.schemaRecommendations,
    "La base de schema ya es razonable."
  );
  renderSuggestionList(
    trustSuggestionsNode,
    data.trustRecommendations,
    "Las senales de confianza detectadas ya son utiles."
  );
  renderSuggestionList(
    structureSuggestionsNode,
    [...data.structureRecommendations, ...data.technicalRecommendations],
    "La estructura actual no necesita grandes cambios."
  );
}

function setLoadingState(isLoading, domain) {
  form.querySelector("button[type='submit']").disabled = isLoading;
  formStatusNode.textContent = isLoading
    ? `Analizando ${domain}...`
    : "";
}

async function analyzeSite(url) {
  if (window.location.protocol === "file:") {
    throw new Error(
      "Estas abriendo el HTML directamente. Arranca el servidor con 'npm start' y abre http://localhost:3000."
    );
  }

  const response = await fetch("/api/analyze", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ url })
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "No se pudo analizar la web.");
  }

  return payload;
}

async function handleSubmit(event) {
  event.preventDefault();
  const url = form.elements.url.value.trim();
  const domain = getDomainFromInput(url);

  setLoadingState(true, domain);

  try {
    const result = await analyzeSite(url);
    const { analysis, actionPlan, concreteRecommendations } = result;

    scoreNode.textContent = analysis.scores.average;
    heroScoreNode.textContent = analysis.scores.average;
    domainNode.textContent = `Analizando: ${analysis.target.domain}`;
    summaryNode.textContent = actionPlan.summary;
    priorityNode.textContent = actionPlan.priority;
    renderQuickWins(actionPlan.quickWins);
    renderPlan(actionPlan.phases);
    setCategoryScores(analysis.scores);
    renderConcreteRecommendations(concreteRecommendations);
    formStatusNode.textContent = "Diagnostico completado.";
    document.getElementById("action-plan").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    formStatusNode.textContent =
      error.message === "Failed to fetch"
        ? "No se pudo conectar con el backend. Arranca la app con 'npm start' y abre http://localhost:3000."
        : error.message;
  } finally {
    form.querySelector("button[type='submit']").disabled = false;
  }
}

form.addEventListener("submit", handleSubmit);
setCategoryScores({
  metadata: "--",
  structure: "--",
  schema: "--",
  trust: "--",
  speed: "--"
});
renderConcreteRecommendations({
  title: { current: "--", proposed: "--" },
  metaDescription: { current: "--", proposed: "--" },
  h1: { current: "--", proposed: "--" },
  faqQuestions: [],
  faqHtml: "",
  schemaRecommendations: [],
  trustRecommendations: [],
  structureRecommendations: [],
  technicalRecommendations: []
});

const revealNodes = document.querySelectorAll(
  ".section, .proof-strip, .hero-copy, .hero-panel"
);

const observer = new IntersectionObserver(
  (entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      }
    });
  },
  { threshold: 0.14 }
);

revealNodes.forEach((node) => {
  node.setAttribute("data-reveal", "");
  observer.observe(node);
});
