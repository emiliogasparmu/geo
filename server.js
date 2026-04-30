const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*"
  });
  response.end(JSON.stringify(payload));
}

function sendFile(response, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";

  fs.readFile(filePath, (error, content) => {
    if (error) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }

    response.writeHead(200, { "Content-Type": contentType });
    response.end(content);
  });
}

function safeNormalizeUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) {
    throw new Error("Introduce una URL valida.");
  }

  const normalized = raw.startsWith("http://") || raw.startsWith("https://")
    ? raw
    : `https://${raw}`;

  const url = new URL(normalized);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Solo se admiten URLs http o https.");
  }

  return url;
}

function stripTags(input) {
  return String(input || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeHtmlEntities(input) {
  return String(input || "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function collectMatches(html, regex, mapper = (match) => match[1]) {
  const results = [];
  let match;

  while ((match = regex.exec(html)) !== null) {
    results.push(mapper(match));
  }

  return results;
}

function extractTextByTag(html, tagName) {
  const regex = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "gi");
  return collectMatches(html, regex, (match) => decodeHtmlEntities(stripTags(match[1])));
}

function extractMetaContent(html, name) {
  const patterns = [
    new RegExp(`<meta[^>]+name=["']${name}["'][^>]+content=["']([^"']*)["'][^>]*>`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+name=["']${name}["'][^>]*>`, "i"),
    new RegExp(`<meta[^>]+property=["']${name}["'][^>]+content=["']([^"']*)["'][^>]*>`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']${name}["'][^>]*>`, "i")
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) {
      return decodeHtmlEntities(match[1].trim());
    }
  }

  return "";
}

function extractCanonical(html) {
  const patterns = [
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["'][^>]*>/i,
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["'][^>]*>/i
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) {
      return match[1].trim();
    }
  }

  return "";
}

function extractJsonLd(html) {
  const regex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const blocks = [];
  let match;

  while ((match = regex.exec(html)) !== null) {
    const raw = match[1].trim();
    try {
      const parsed = JSON.parse(raw);
      blocks.push(parsed);
    } catch {
      blocks.push(raw);
    }
  }

  return blocks;
}

function flattenJsonLdTypes(block, bucket) {
  if (!block) return;

  if (Array.isArray(block)) {
    block.forEach((item) => flattenJsonLdTypes(item, bucket));
    return;
  }

  if (typeof block !== "object") return;

  const type = block["@type"];
  if (Array.isArray(type)) {
    type.forEach((item) => bucket.add(String(item)));
  } else if (type) {
    bucket.add(String(type));
  }

  Object.values(block).forEach((value) => {
    if (value && typeof value === "object") {
      flattenJsonLdTypes(value, bucket);
    }
  });
}

function extractFaqSignals(html, jsonLdBlocks) {
  const detailsCount = (html.match(/<details\b/gi) || []).length;
  const faqTextMatches = collectMatches(
    html,
    /<(h2|h3|section|div)[^>]*>([\s\S]*?)<\/\1>/gi,
    (match) => decodeHtmlEntities(stripTags(match[2])).toLowerCase()
  ).filter((text) => text.includes("faq") || text.includes("preguntas frecuentes"));

  const types = new Set();
  jsonLdBlocks.forEach((block) => flattenJsonLdTypes(block, types));
  const hasFaqSchema = types.has("FAQPage");

  return {
    detailsCount,
    faqSectionMentions: faqTextMatches.length,
    hasFaqSchema
  };
}

function detectTrustSignals(html, text) {
  const lowered = text.toLowerCase();

  return {
    hasAuthor: /autor|equipo|expert|especialista|redactado por|reviewed by/i.test(html),
    hasCases: /caso de exito|casos de exito|testimonio|testimonios|resena|resenas|opinion|opiniones|clientes/i.test(lowered),
    hasContact: /contacto|telefono|email|correo|whatsapp|direccion/i.test(lowered),
    hasComparison: /comparativa|comparar|vs\.|frente a/i.test(lowered)
  };
}

function scoreSpeed(metrics) {
  let score = 100;
  if (metrics.ttfbMs > 1800) score -= 30;
  else if (metrics.ttfbMs > 900) score -= 15;

  if (metrics.downloadMs > 2500) score -= 25;
  else if (metrics.downloadMs > 1200) score -= 10;

  if (metrics.htmlBytes > 1_000_000) score -= 20;
  else if (metrics.htmlBytes > 350_000) score -= 10;

  return Math.max(20, Math.min(100, score));
}

function analyzeHtml(targetUrl, html, metrics) {
  const title = extractTextByTag(html, "title")[0] || "";
  const metaDescription = extractMetaContent(html, "description");
  const ogTitle = extractMetaContent(html, "og:title");
  const canonical = extractCanonical(html);
  const headings = {
    h1: extractTextByTag(html, "h1"),
    h2: extractTextByTag(html, "h2"),
    h3: extractTextByTag(html, "h3")
  };
  const jsonLdBlocks = extractJsonLd(html);
  const jsonLdTypes = new Set();
  jsonLdBlocks.forEach((block) => flattenJsonLdTypes(block, jsonLdTypes));

  const plainText = decodeHtmlEntities(stripTags(html));
  const faqSignals = extractFaqSignals(html, jsonLdBlocks);
  const trustSignals = detectTrustSignals(html, plainText);
  const speedScore = scoreSpeed(metrics);
  const pageTextLength = plainText.length;

  const categoryScores = {
    metadata: 0,
    structure: 0,
    schema: 0,
    trust: 0,
    speed: speedScore
  };

  if (title.length >= 20 && title.length <= 70) categoryScores.metadata += 40;
  if (metaDescription.length >= 80 && metaDescription.length <= 180) categoryScores.metadata += 40;
  if (canonical) categoryScores.metadata += 20;

  if (headings.h1.length === 1) categoryScores.structure += 35;
  if (headings.h2.length >= 3) categoryScores.structure += 30;
  if (pageTextLength > 1200) categoryScores.structure += 20;
  if (faqSignals.detailsCount > 0 || faqSignals.faqSectionMentions > 0) categoryScores.structure += 15;

  if (jsonLdTypes.size > 0) categoryScores.schema += 50;
  if (faqSignals.hasFaqSchema) categoryScores.schema += 25;
  if (jsonLdTypes.has("Organization") || jsonLdTypes.has("LocalBusiness") || jsonLdTypes.has("WebSite")) {
    categoryScores.schema += 25;
  }

  if (trustSignals.hasAuthor) categoryScores.trust += 30;
  if (trustSignals.hasCases) categoryScores.trust += 30;
  if (trustSignals.hasContact) categoryScores.trust += 20;
  if (trustSignals.hasComparison) categoryScores.trust += 20;

  const average = Math.round(
    (
      categoryScores.metadata +
      categoryScores.structure +
      categoryScores.schema +
      categoryScores.trust +
      categoryScores.speed
    ) / 5
  );

  return {
    target: {
      url: targetUrl.toString(),
      domain: targetUrl.hostname.replace("www.", "")
    },
    metadata: {
      title,
      metaDescription,
      ogTitle,
      canonical
    },
    headings,
    schema: {
      count: jsonLdBlocks.length,
      types: [...jsonLdTypes]
    },
    faq: faqSignals,
    trust: trustSignals,
    page: {
      textLength: pageTextLength,
      internalSignals: {
        hasTitle: Boolean(title),
        hasMetaDescription: Boolean(metaDescription),
        hasSingleH1: headings.h1.length === 1
      }
    },
    technical: {
      ttfbMs: metrics.ttfbMs,
      downloadMs: metrics.downloadMs,
      htmlBytes: metrics.htmlBytes
    },
    scores: {
      average,
      ...categoryScores
    }
  };
}

function buildActionPlan(analysis) {
  const { scores, metadata, headings, schema, trust, faq, page, technical, target } = analysis;
  const opportunities = [];

  if (!metadata.metaDescription) opportunities.push("anadir una meta description clara y orientada a intencion");
  if (headings.h1.length !== 1) opportunities.push("dejar un unico H1 que resuma la propuesta principal");
  if (headings.h2.length < 3) opportunities.push("crear mas bloques H2 con preguntas o subtemas claros");
  if (schema.count === 0) opportunities.push("implementar schema basico de Organization, WebSite o Service");
  if (!faq.hasFaqSchema) opportunities.push("anadir FAQPage si existe una seccion de preguntas frecuentes");
  if (!trust.hasCases) opportunities.push("publicar casos, testimonios o pruebas visibles");
  if (!trust.hasAuthor) opportunities.push("mostrar autor, equipo o experto responsable");
  if (technical.ttfbMs > 900) opportunities.push("mejorar respuesta del servidor y tiempos iniciales");

  const summary =
    scores.average < 45
      ? "La web tiene una base debil para aparecer en respuestas de IA."
      : scores.average < 75
        ? "La web tiene base util, pero necesita mejores senales semanticas y de confianza."
        : "La web ya presenta buenas senales para GEO y ahora toca consolidar cobertura y autoridad.";

  return {
    summary,
    priority:
      opportunities[0] ||
      "Mantener consistencia semantica y ampliar contenido orientado a preguntas reales.",
    quickWins: opportunities.slice(0, 3),
    phases: [
      {
        phase: "Fase 1",
        title: "Corregir bloques basicos de interpretacion",
        text: `Empieza por ${target.domain}. Asegura metadatos claros, un unico H1 y una jerarquia visible que una IA pueda resumir sin ambiguedad.`,
        steps: [
          metadata.title ? `Revisar title actual: "${metadata.title}".` : "Crear un title especifico y util para la pagina.",
          metadata.metaDescription
            ? `Mejorar la meta description actual para que responda mejor a la intencion.`
            : "Anadir una meta description con beneficio, contexto y lenguaje natural.",
          headings.h1.length === 1
            ? `Revisar el H1 actual para que exprese claramente el servicio o propuesta.`
            : "Dejar un solo H1 y usar H2/H3 para preguntas, objeciones y subtemas."
        ]
      },
      {
        phase: "Fase 2",
        title: "Crear contenido facil de citar por IA",
        text: "Reordena el contenido para que responda preguntas reales con bloques directos, comparables y reutilizables por motores generativos.",
        steps: [
          "Anadir un bloque FAQ visible con respuestas concretas y cortas.",
          "Crear H2 orientados a preguntas del usuario y H3 con detalles o comparativas.",
          page.textLength < 1200
            ? "Ampliar contenido util con definiciones, pasos, ejemplos y objeciones."
            : "Revisar si el contenido actual responde de forma directa y no solo comercial."
        ]
      },
      {
        phase: "Fase 3",
        title: "Reforzar schema y confianza",
        text: "Las IAs citan mejor lo que parece estructurado, verificable y consistente.",
        steps: [
          schema.count > 0
            ? `Mantener y ampliar los schemas detectados: ${schema.types.join(", ")}.`
            : "Implementar Organization, WebSite y el schema especifico del negocio.",
          faq.hasFaqSchema
            ? "Revisar que el FAQPage coincida exactamente con las preguntas visibles en HTML."
            : "Si hay FAQ, acompanar la seccion con schema FAQPage.",
          trust.hasCases
            ? "Destacar mejor los casos y resultados para que sirvan como prueba citables."
            : "Publicar casos, resenas o resultados concretos que refuercen autoridad."
        ]
      },
      {
        phase: "Fase 4",
        title: "Mejorar rendimiento y validar en buscadores de IA",
        text: "Un contenido bueno pierde fuerza si carga lento o no se valida contra prompts reales.",
        steps: [
          `TTFB estimado actual: ${technical.ttfbMs} ms. Reduce latencia si supera 900 ms.`,
          `Tamano HTML estimado: ${Math.round(technical.htmlBytes / 1024)} KB. Simplifica si es excesivo.`,
          "Probar prompts reales en ChatGPT, Gemini y Perplexity y documentar si la marca aparece, se cita o queda fuera."
        ]
      }
    ]
  };
}

function toTitleCase(text) {
  return String(text || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function cleanCandidate(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .replace(/[|>-]+/g, " ")
    .trim();
}

function buildConcreteRecommendations(analysis) {
  const { metadata, headings, schema, faq, trust, page, target, technical } = analysis;
  const currentTitle = cleanCandidate(metadata.title);
  const currentH1 = cleanCandidate(headings.h1[0] || "");
  const baseTopic = currentH1 || currentTitle || target.domain.replace(/\./g, " ");
  const titleBase = toTitleCase(baseTopic).slice(0, 46) || "Servicio principal";
  const proposedTitle = `${titleBase} | Guia, FAQ y solucion`;
  const proposedMeta = `Descubre ${baseTopic.toLowerCase()} con respuestas claras, preguntas frecuentes, pruebas de confianza y una estructura pensada para aparecer en buscadores con IA.`;
  const proposedH1 = currentH1 || `Todo sobre ${baseTopic.toLowerCase()} explicado de forma clara`;
  const faqQuestions = [
    `Que ofrece exactamente ${target.domain}?`,
    `Para quien es recomendable ${baseTopic.toLowerCase()}?`,
    `Como funciona ${baseTopic.toLowerCase()} paso a paso?`,
    `Que diferencia a ${target.domain} frente a otras opciones?`
  ];
  const faqAnswers = [
    `${target.domain} ofrece una solucion orientada a resolver ${baseTopic.toLowerCase()} con una propuesta clara, una explicacion facil de entender y contenido preparado para responder dudas reales.`,
    `${baseTopic} es recomendable para usuarios o empresas que buscan una solucion fiable, quieren entender rapidamente como funciona y necesitan confianza antes de tomar una decision.`,
    `${baseTopic} puede explicarse paso a paso mostrando el problema, la solucion, el proceso de trabajo y las pruebas que justifican por que esa opcion merece ser elegida.`,
    `${target.domain} puede diferenciarse si comunica mejor su propuesta, muestra pruebas reales, responde objeciones frecuentes y estructura su contenido para que una IA pueda resumirlo con claridad.`
  ];
  const schemaRecommendations = [];

  if (!schema.types.includes("Organization") && !schema.types.includes("LocalBusiness")) {
    schemaRecommendations.push("Anadir schema Organization o LocalBusiness con nombre, URL, logo y datos de contacto.");
  }
  if (!schema.types.includes("WebSite")) {
    schemaRecommendations.push("Anadir schema WebSite para reforzar la entidad del dominio.");
  }
  if (!faq.hasFaqSchema) {
    schemaRecommendations.push("Anadir schema FAQPage vinculado a preguntas visibles en HTML.");
  }
  if (!schema.types.includes("Service") && !schema.types.includes("Product")) {
    schemaRecommendations.push("Anadir schema Service o Product en la pagina principal de conversion.");
  }

  const trustRecommendations = [];
  if (!trust.hasAuthor) {
    trustRecommendations.push("Crear un bloque de autor o equipo experto con nombre, rol y experiencia.");
  }
  if (!trust.hasCases) {
    trustRecommendations.push("Anadir 2 o 3 casos, testimonios o resultados concretos cerca del CTA.");
  }
  if (!trust.hasContact) {
    trustRecommendations.push("Mostrar telefono, email o formulario visible sin obligar a navegar demasiado.");
  }
  if (!trust.hasComparison) {
    trustRecommendations.push("Crear una seccion comparativa tipo 'por que elegirnos frente a otras opciones'.");
  }

  const structureRecommendations = [];
  if (headings.h1.length !== 1) {
    structureRecommendations.push("Dejar un unico H1 que resuma la promesa principal de la pagina.");
  }
  if (headings.h2.length < 3) {
    structureRecommendations.push("Crear al menos 4 H2: problema, solucion, prueba, FAQ.");
  }
  if (page.textLength < 1200) {
    structureRecommendations.push("Ampliar la pagina con respuestas, objeciones, comparativas y proceso de trabajo.");
  }

  const technicalRecommendations = [];
  if (technical.ttfbMs > 900) {
    technicalRecommendations.push(`Reducir el TTFB actual de ${technical.ttfbMs} ms optimizando hosting, cache o backend.`);
  }
  if (technical.htmlBytes > 350000) {
    technicalRecommendations.push(`Reducir el HTML actual de ${Math.round(technical.htmlBytes / 1024)} KB simplificando bloques y carga innecesaria.`);
  }

  return {
    title: {
      current: currentTitle || "No detectado",
      proposed: proposedTitle
    },
    metaDescription: {
      current: metadata.metaDescription || "No detectada",
      proposed: proposedMeta.slice(0, 180)
    },
    h1: {
      current: currentH1 || "No detectado",
      proposed: proposedH1
    },
    faqQuestions,
    faqHtml: buildFaqHtml(faqQuestions, faqAnswers),
    schemaRecommendations,
    trustRecommendations,
    structureRecommendations,
    technicalRecommendations
  };
}

function buildFaqHtml(questions, answers) {
  const items = questions.map((question, index) => {
    const answer = answers[index] || "Respuesta pendiente de completar.";
    return `  <details>\n    <summary>${question}</summary>\n    <p>${answer}</p>\n  </details>`;
  });

  return [
    '<section class="faq-block">',
    "  <h2>Preguntas frecuentes</h2>",
    ...items,
    "</section>"
  ].join("\n");
}

function requestUrl(targetUrl, redirectCount = 0) {
  const client = targetUrl.protocol === "https:" ? https : http;

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const request = client.request(
      targetUrl,
      {
        method: "GET",
        headers: {
          "User-Agent": "GeoAIStudioBot/1.0 (+diagnostico GEO local)"
        }
      },
      (response) => {
        const headersReceivedAt = Date.now();
        const statusCode = response.statusCode || 0;
        const location = response.headers.location;

        if ([301, 302, 307, 308].includes(statusCode) && location) {
          if (redirectCount >= 5) {
            reject(new Error("Demasiadas redirecciones al analizar la URL."));
            return;
          }

          const redirectedUrl = new URL(location, targetUrl);
          response.resume();
          requestUrl(redirectedUrl, redirectCount + 1).then(resolve).catch(reject);
          return;
        }

        if (statusCode < 200 || statusCode >= 300) {
          response.resume();
          reject(new Error(`No se pudo analizar la URL. Respuesta ${statusCode}.`));
          return;
        }

        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const finishedAt = Date.now();
          const buffer = Buffer.concat(chunks);
          resolve({
            finalUrl: targetUrl,
            html: buffer.toString("utf8"),
            metrics: {
              ttfbMs: headersReceivedAt - startedAt,
              downloadMs: finishedAt - headersReceivedAt,
              htmlBytes: buffer.length
            }
          });
        });
      }
    );

    request.on("error", () => {
      reject(new Error("No se pudo conectar con la URL indicada."));
    });

    request.setTimeout(12000, () => {
      request.destroy();
      reject(new Error("Tiempo de espera agotado al analizar la URL."));
    });

    request.end();
  });
}

async function analyzeUrl(input) {
  const url = safeNormalizeUrl(input);
  const page = await requestUrl(url);
  const analysis = analyzeHtml(page.finalUrl, page.html, page.metrics);
  const actionPlan = buildActionPlan(analysis);
  const concreteRecommendations = buildConcreteRecommendations(analysis);

  return {
    analyzedAt: new Date().toISOString(),
    analysis,
    actionPlan,
    concreteRecommendations
  };
}

async function handleApiAnalyze(request, response) {
  try {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }

    const rawBody = Buffer.concat(chunks).toString("utf8");
    const body = rawBody ? JSON.parse(rawBody) : {};
    const result = await analyzeUrl(body.url);
    sendJson(response, 200, result);
  } catch (error) {
    sendJson(response, 400, {
      error: error.message || "No se pudo completar el analisis."
    });
  }
}

const server = http.createServer((request, response) => {
  if (!request.url) {
    response.writeHead(400);
    response.end("Bad request");
    return;
  }

  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);

  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    });
    response.end();
    return;
  }

  if (requestUrl.pathname === "/healthz" && request.method === "GET") {
    sendJson(response, 200, { ok: true });
    return;
  }

  if (requestUrl.pathname === "/api/analyze" && request.method === "POST") {
    handleApiAnalyze(request, response);
    return;
  }

  const filePath = requestUrl.pathname === "/"
    ? path.join(ROOT, "index.html")
    : path.join(ROOT, requestUrl.pathname.replace(/^\/+/, ""));

  if (!filePath.startsWith(ROOT)) {
    response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Forbidden");
    return;
  }

  sendFile(response, filePath);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`GeoAI Studio disponible en puerto ${PORT}`);
});
