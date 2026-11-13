CREATE TYPE "MessageFeedback" AS ENUM ('LIKE', 'DISLIKE');

ALTER TABLE "messages"
  ADD COLUMN "feedback" "MessageFeedback";
