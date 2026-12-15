export const part = (text = "", source = text ? "request" : "none", quote = text) => ({ text, source, quote });
export const email = (fields = {}) => ({
  body: "Tuesday works.", salutation: part(), recipient: part(), greetingPunctuation: "",
  closing: part(), sender: part(), ...fields,
});
