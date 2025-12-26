FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV TZ=UTC

WORKDIR /app

COPY api/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt

COPY . .

CMD ["bash", "-c", "scripts/wait_for_db.sh 40 3 && uvicorn api.main:app --host 0.0.0.0 --port ${API_PORT:-8000}"]
