<#
.SYNOPSIS
  Builds the Docker image from the Dockerfile and pushes it to registry.patterson.house.

.DESCRIPTION
  Tags the image as registry.patterson.house/texas_holdem:<yyyyMMdd_HHmmss> (local date/time) and :latest,
  and pushes both tags.
  Requires Docker and a prior `docker login registry.patterson.house`.

.EXAMPLE
  ./publish.ps1
#>
$ErrorActionPreference = 'Stop'

$image = 'registry.patterson.house/texas_holdem'
$tag = Get-Date -Format 'yyyyMMdd_HHmmss'
$reference = "${image}:${tag}"
$latest = "${image}:latest"

# Build from the directory containing this script so the Dockerfile and context are found.
Push-Location $PSScriptRoot
try {
    Write-Host "Building $reference ..."
    docker build --tag $reference --tag $latest --file Dockerfile .
    if ($LASTEXITCODE -ne 0) { throw "docker build failed (exit code $LASTEXITCODE)" }

    foreach ($ref in @($reference, $latest)) {
        Write-Host "Pushing $ref ..."
        docker push $ref
        if ($LASTEXITCODE -ne 0) { throw "docker push of $ref failed (exit code $LASTEXITCODE). Did you run 'docker login registry.patterson.house'?" }
    }

    Write-Host "Published $reference and $latest"
}
finally {
    Pop-Location
}
