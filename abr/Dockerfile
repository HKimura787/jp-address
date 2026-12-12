FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY *.py ./
ENV PYTHONUNBUFFERED=1 POLARS_MAX_THREADS=2 OPENBLAS_NUM_THREADS=1
CMD ["python","fetch.py"]
