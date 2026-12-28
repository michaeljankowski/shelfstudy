// A small database-course corpus and questions with a known answer-bearing sentence each.
// A question is answered by retrieval when one of the returned chunks contains `answer`.
// 'lexical' questions reuse the notes' own words; 'paraphrase' ones say the same thing in other
// words, which is where keyword search is expected to fail and embeddings to help.

export interface FixtureNote { filename: string; text: string }
export interface FixtureQuestion { question: string; answer: string; kind: 'lexical' | 'paraphrase' }

export const NOTES: FixtureNote[] = [
  {
    filename: 'joins.txt',
    text: `SQL joins combine rows from two or more tables using a related column.

An inner join returns only the rows that have a match in both tables. Rows without a partner are dropped from the result.

A left outer join keeps every row from the left table and fills the right side with NULL when no match exists. A right outer join does the reverse.

A full outer join returns all rows from both tables, with NULL on whichever side has no match.

A cross join produces the Cartesian product: every row of the first table paired with every row of the second, so 10 rows and 20 rows give 200 rows.

A self join joins a table to itself using two aliases, which is how you compare rows within one table, such as an employee and their manager.

The ON clause states the join condition. Forgetting it, or writing a condition that is always true, silently turns an inner join into a cross join.`,
  },
  {
    filename: 'normalization.txt',
    text: `Normalization organizes tables to reduce redundancy and prevent update anomalies.

First normal form requires atomic values: each cell holds one value and there are no repeating groups or arrays inside a column.

Second normal form applies to tables with a composite key. Every non-key attribute must depend on the whole key, not just part of it. A partial dependency means the table should be split.

Third normal form removes transitive dependencies: a non-key attribute must depend only on the key, not on another non-key attribute. The rule of thumb is that every attribute depends on the key, the whole key, and nothing but the key.

Boyce-Codd normal form is a stricter version of third normal form. Every determinant of a functional dependency must be a candidate key.

Denormalization deliberately reintroduces redundancy to speed up reads, at the cost of harder writes and possible inconsistency. Reporting databases often do this.`,
  },
  {
    filename: 'indexes.txt',
    text: `An index is a separate data structure that lets the database find rows without scanning the whole table.

A B-tree index keeps keys in sorted order in a balanced tree. It supports equality, range queries and ORDER BY, and lookups take logarithmic time.

A hash index maps a key through a hash function to a bucket. It is fast for equality lookups but cannot answer range queries because hashing destroys ordering.

A composite index covers several columns, and column order matters. An index on (last_name, first_name) helps a search on last_name alone but not a search on first_name alone, because of the leftmost prefix rule.

A covering index contains every column a query needs, so the database answers from the index and never reads the table rows.

Indexes are not free. Each insert, update or delete must also maintain every index on the table, so too many indexes slow down writes and use extra disk space.`,
  },
  {
    filename: 'transactions.txt',
    text: `A transaction is a group of operations that the database treats as one unit of work.

ACID names four guarantees. Atomicity means all of the operations happen or none do. Consistency means a transaction moves the database from one valid state to another.

Isolation means concurrent transactions do not see each other's partial work. Durability means once a transaction commits, its changes survive a crash.

A commit makes the changes permanent. A rollback undoes everything since the transaction began, which is how atomicity is implemented when an error occurs midway.

Write-ahead logging gives durability: the database writes a description of each change to a log on disk before it modifies the data pages, so after a crash it can replay the log.

A savepoint marks a point inside a transaction that you can roll back to without abandoning the whole transaction.`,
  },
  {
    filename: 'concurrency.txt',
    text: `Isolation levels trade correctness against concurrency. Stronger levels prevent more anomalies but allow fewer transactions to run at once.

A dirty read happens when a transaction reads data that another transaction has changed but not yet committed. READ COMMITTED prevents dirty reads.

A non-repeatable read happens when a transaction reads the same row twice and gets different values because another transaction committed a change in between. REPEATABLE READ prevents it.

A phantom read happens when a repeated query returns new rows that another transaction inserted. SERIALIZABLE, the strictest level, prevents phantoms by making transactions behave as if they ran one after another.

A deadlock occurs when two transactions each hold a lock the other needs. The database detects the cycle and aborts one transaction, the victim, so the other can continue.

Optimistic concurrency control assumes conflicts are rare. It lets transactions proceed without locks and checks at commit time whether the data changed, retrying on conflict.`,
  },
  {
    filename: 'optimization.txt',
    text: `The query optimizer chooses an execution plan by estimating the cost of the alternatives using table statistics.

EXPLAIN shows the plan the optimizer chose without running the query. EXPLAIN ANALYZE actually runs it and reports real row counts and timings next to the estimates.

A sequential scan reads every row of a table. For a small table, or a query that returns most of the rows, it can be faster than using an index.

Stale statistics cause bad plans. Running ANALYZE refreshes the row-count and value-distribution estimates the optimizer depends on.

A nested loop join repeats an inner lookup for each outer row and suits small inputs with an index. A hash join builds a hash table from one input and probes it with the other, which suits large unsorted inputs.

Selecting only the columns you need and filtering early reduces the data every later step has to process. SELECT * defeats covering indexes.`,
  },
];

export const QUESTIONS: FixtureQuestion[] = [
  { kind: 'lexical', question: 'What does a left outer join do when there is no match?', answer: 'fills the right side with NULL when no match exists' },
  { kind: 'lexical', question: 'How many rows does a cross join of 10 rows and 20 rows produce?', answer: '10 rows and 20 rows give 200 rows' },
  { kind: 'lexical', question: 'What is a self join used for?', answer: 'compare rows within one table' },
  { kind: 'lexical', question: 'What happens if you forget the ON clause in a join?', answer: 'silently turns an inner join into a cross join' },
  { kind: 'lexical', question: 'What does second normal form require for a composite key?', answer: 'must depend on the whole key, not just part of it' },
  { kind: 'lexical', question: 'What is a transitive dependency in third normal form?', answer: 'must depend only on the key, not on another non-key attribute' },
  { kind: 'lexical', question: 'How does Boyce-Codd normal form differ from third normal form?', answer: 'Every determinant of a functional dependency must be a candidate key' },
  { kind: 'lexical', question: 'Why can a hash index not answer range queries?', answer: 'hashing destroys ordering' },
  { kind: 'lexical', question: 'What is the leftmost prefix rule for a composite index?', answer: 'helps a search on last_name alone but not a search on first_name alone' },
  { kind: 'lexical', question: 'What is a covering index?', answer: 'answers from the index and never reads the table rows' },
  { kind: 'lexical', question: 'What does write-ahead logging provide?', answer: 'writes a description of each change to a log on disk before it modifies the data pages' },
  { kind: 'lexical', question: 'What is a dirty read and which isolation level prevents it?', answer: 'READ COMMITTED prevents dirty reads' },
  { kind: 'lexical', question: 'What is a phantom read?', answer: 'repeated query returns new rows that another transaction inserted' },
  { kind: 'lexical', question: 'What does EXPLAIN ANALYZE do differently from EXPLAIN?', answer: 'actually runs it and reports real row counts and timings' },
  { kind: 'paraphrase', question: 'How do I keep all the rows from one table even if the other table has nothing matching?', answer: 'keeps every row from the left table' },
  { kind: 'paraphrase', question: 'Why do too many lookup structures on a table make saving data slower?', answer: 'too many indexes slow down writes' },
  { kind: 'paraphrase', question: 'What stops my money transfer from being half done if the server crashes mid-way?', answer: 'all of the operations happen or none do' },
  { kind: 'paraphrase', question: 'What happens when two sessions are each waiting on a resource the other one holds?', answer: 'The database detects the cycle and aborts one transaction' },
  { kind: 'paraphrase', question: 'When is it OK to store duplicate information on purpose?', answer: 'deliberately reintroduces redundancy to speed up reads' },
  { kind: 'paraphrase', question: 'Why would the database skip my lookup structure and read the entire table?', answer: 'a query that returns most of the rows, it can be faster than using an index' },
];
