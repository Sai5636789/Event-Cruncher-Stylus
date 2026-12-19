// Centralized destination URLs for True Digital Poiesis (TDP)
// Update GC_URL when Grammar Cruncher is deployed to a live environment.

const appConfig = {
  // ECS entry point
  ECS_URL: '/start',

  // Dedicated Recording Space path
  RECORDING_SPACE_URL: '/recording-space',

  // Grammar Cruncher student application URL
  // Directly opens the independent Grammar Cruncher instance on port 8080
  GC_URL: process.env.REACT_APP_GC_URL || 'http://localhost:8080',
};

export default appConfig;

