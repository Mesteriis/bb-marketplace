PORT := {{port}}

.PHONY: run
run:
	./scripts/run.sh $(PORT)
{{#docker}}

image:
	docker build -t {{name}} -f docker/Dockerfile .
{{/docker}}
