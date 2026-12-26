import schema from "./email-response.schema.json" with { type: "json" };

export const EMAIL_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: { name: "ghostwriter_email_v1", strict: true, schema },
};

// The schema is model input too. Reserve its UTF-8 upper bound, not just the prose.
export const EMAIL_FORMAT_TOKENS = new TextEncoder().encode(JSON.stringify(EMAIL_RESPONSE_FORMAT)).length;
