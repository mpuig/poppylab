// Match the Poppy deployment catalog limit while bounding each tool response.
export const MAX_OFFERED_SERVICES = 50;
export const OFFERED_SERVICES_PAGE_SIZE = 20;
export const MAX_OFFERED_SERVICES_PAGE = Math.ceil(
  MAX_OFFERED_SERVICES / OFFERED_SERVICES_PAGE_SIZE,
);
