// Every sentence the bot says by itself, in English. `texts` in the configuration replaces any of them, for example
// with another language. Words in braces are filled in, and may be left out.

export const texts = {
  later: "This takes a little longer. The answer follows here.",
  reset: "Forgotten. I start afresh in this channel.",
  onlyOne: "(There is more, but I may post only one message in this channel.)",
  tooLong: "(The answer went on. This is as much as I may write.)",
  cutOff: "(The answer was longer than the model may write.)",

  memberMinute: "That was a lot of questions. Try again in {seconds} s.",
  everyoneMinute: "Many people are asking right now. Try again in {seconds} s.",
  memberDay: "You have used up your questions for today. New ones come at midnight.",
  everyoneDay: "Today's budget for answers is used up. It starts anew at midnight.",
  waiting: "Several questions are waiting in this channel already. Try again in a moment.",
  unknownModel: "I do not know this model. I have: {models}",
  tooSlow: "The model did not answer in time. Try again, or ask for something shorter.",
  noLater: "The model needed longer than a command may take. Later answers need this channel under “Channels for messages of its own”, which the server's owner chooses.",
  noChannel: "I could not read the channel just now. Try again in a moment.",
  stopped: "I was stopped before the answer was there. Ask again in a moment.",
  broken: "Something went wrong here. Whoever runs me finds the reason in my log.",

  key: "I am not allowed to use this model. Whoever runs me has to look at it.",
  model: "The provider does not know this model. Whoever runs me has to look at it.",
  paid: "The account for this model has no money left or reached its limit. Whoever runs me has to look at it.",
  quota: "The provider's allowance for this model is used up for today.",
  busy: "The model has too much to do right now. Try again in a minute.",
  long: "This is more than the model can read at once. Try a shorter question, or /ask-reset.",
  refused: "The model does not answer this.",
  request: "The model could not take this question. Whoever runs me finds the reason in my log.",
  network: "I cannot reach the model right now. Try again in a minute.",
  empty: "The model gave no answer. Try again, or ask in another way."
};

/** @typedef {typeof texts} Texts */

/** The most characters of a text: Stellarr shows no more of the reason why there is no answer. */
export const longestText = 200;

/** Puts the values into the braces. @param {string} text @param {Record<string, string | number>} values */
export const fill = (text, values) => text.replace(/\{(\w+)\}/g, (whole, name) => String(values[name] ?? whole));
