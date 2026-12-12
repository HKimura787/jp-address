FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN pip install --no-cache-dir osmium==4.1.1 requests google-cloud-storage shapely pyproj numpy pyshp
COPY *.py ./
ENV PYTHONUNBUFFERED=1
CMD ["python","osm.py"]
