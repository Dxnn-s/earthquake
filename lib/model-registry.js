const MODELS = {
  baseline_rate_poisson_v1: {
    model_id: "baseline_rate_poisson_v1",
    model_family: "rate_forecast",
    model_version: "1.0.0",
    label: "Baseline rate forecast",
    status: "active",
    description: "Poisson-style event-rate forecast with magnitude-band probabilities and anomaly scoring.",
  },
  aftershock_omori_v1: {
    model_id: "aftershock_omori_v1",
    model_family: "aftershock_forecast",
    model_version: "1.0.0",
    label: "Aftershock model",
    status: "active",
    description: "Simple Omori-style decay score based on recent M5+ mainshock candidates.",
  },
  professor_gu_equation_v1: {
    model_id: "professor_gu_equation_v1",
    model_family: "equation_adapter",
    model_version: "placeholder",
    label: "Professor Gu equation adapter",
    status: "placeholder",
    description: "Reserved adapter slot for Professor Gu's equations once available.",
  },
};

function listModels() {
  return Object.values(MODELS);
}

function getModel(modelId) {
  return MODELS[modelId] || MODELS.baseline_rate_poisson_v1;
}

function requireRunnableModel(modelId) {
  const model = getModel(modelId);
  if (model.status !== "active") {
    const err = new Error(`${model.label} is registered but not implemented yet.`);
    err.statusCode = 400;
    err.model = model;
    throw err;
  }
  return model;
}

module.exports = { getModel, listModels, requireRunnableModel };
