# {{name}}

{{description}}

Motto: {{motto}}

{{#docker}}
Run it in Docker on port {{port}}.
{{/docker}}
{{^docker}}
Run it on the machine, port {{port}}.
{{/docker}}
{{#db=postgres}}
The database is PostgreSQL.
{{/db}}
{{^db=none}}
It has a database ({{db}}).
{{/db}}
