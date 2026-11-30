-- Which model produced each assistant chat message (NULL for greetings and user messages).
ALTER TABLE chat_messages ADD COLUMN model varchar(100);
