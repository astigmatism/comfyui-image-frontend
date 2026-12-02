from __future__ import annotations

import asyncio
import hashlib
import io
import os
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from PIL import Image, ImageOps, UnidentifiedImageError

from ..config import Settings
from ..errors import AppError

# Encoder settings shared by every derived picture: a gallery thumbnail and a LoRA display image.
# Both re-encode pixels somebody already cared about, so the quality is set where the artifacts stop
# being visible at the sizes the cards show them at, not where they save the last few kilobytes.
# Neither derived file is the only copy of anything, so changing this never costs an image.
DERIVED_WEBP_QUALITY = 88

# An image artifact is allowed to be far larger than an upload, and a LoRA's display picture is now
# derived from one, so the ceilings that let an artifact be stored let it be read back as well.
_ARTIFACT_MAX_BYTES_FACTOR = 20
_ARTIFACT_MAX_PIXELS_FACTOR = 4


@dataclass(frozen=True)
class StoredImage:
    relative_path: str
    thumbnail_path: str | None
    mime_type: str
    byte_size: int
    width: int
    height: int
    sha256: str


class AssetStore:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.data_dir = settings.data_dir
        self.assets_dir = settings.assets_dir
        self.uploads_dir = settings.uploads_dir
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        self.uploads_dir.mkdir(parents=True, exist_ok=True)

    @property
    def artifact_max_bytes(self) -> int:
        """Byte ceiling a stored image artifact may carry, and so re-read under."""

        return self.settings.upload_max_bytes * _ARTIFACT_MAX_BYTES_FACTOR

    @property
    def artifact_max_pixels(self) -> int:
        """Decoded-pixel ceiling a stored image artifact may carry, and so re-read under."""

        return max(self.settings.upload_max_pixels * _ARTIFACT_MAX_PIXELS_FACTOR, 1)

    def store_upload(self, source: BinaryIO, *, kind: str) -> StoredImage:
        raw = _read_limited(source, self.settings.upload_max_bytes)
        image = self._decode_image(raw)
        if kind == "mask":
            image = _normalize_mask(image)
        else:
            image = ImageOps.exif_transpose(image).convert(
                "RGBA" if "A" in image.getbands() else "RGB"
            )
        buffer = io.BytesIO()
        image.save(buffer, format="PNG", optimize=True)
        normalized = buffer.getvalue()
        relative = f"uploads/{uuid.uuid4()}.png"
        sha256 = hashlib.sha256(normalized).hexdigest()
        self._atomic_write(relative, normalized)
        return StoredImage(
            relative_path=relative,
            thumbnail_path=None,
            mime_type="image/png",
            byte_size=len(normalized),
            width=image.width,
            height=image.height,
            sha256=sha256,
        )

    async def store_upload_async(self, source: BinaryIO, *, kind: str) -> StoredImage:
        """Normalize and durably write an upload without occupying the event loop."""

        return await self._store_async(lambda: self.store_upload(source, kind=kind))

    def store_reference_upload(self, source: BinaryIO) -> StoredImage:
        return self.store_reference_content(_read_limited(source, self.settings.upload_max_bytes))

    def store_reference_content(self, content: bytes) -> StoredImage:
        if not content:
            raise AppError("upload_invalid", "Upload is empty.")
        if len(content) > self.settings.upload_max_bytes:
            raise AppError(
                "upload_too_large",
                f"Upload exceeds the {self.settings.upload_max_bytes:,}-byte limit.",
            )
        image = self._decode_image(content, require_static=True)
        detected_format = str(image.format or "").upper()
        mime_and_extension = {
            "PNG": ("image/png", ".png"),
            "JPEG": ("image/jpeg", ".jpg"),
            "WEBP": ("image/webp", ".webp"),
        }.get(detected_format)
        if mime_and_extension is None:
            raise AppError(
                "upload_invalid", "Reference images must be static PNG, JPEG, or WebP files."
            )
        mime_type, extension = mime_and_extension
        relative = f"uploads/{uuid.uuid4()}{extension}"
        self._atomic_write(relative, content)
        return StoredImage(
            relative_path=relative,
            thumbnail_path=None,
            mime_type=mime_type,
            byte_size=len(content),
            width=image.width,
            height=image.height,
            sha256=hashlib.sha256(content).hexdigest(),
        )

    async def store_reference_upload_async(self, source: BinaryIO) -> StoredImage:
        return await self._store_async(lambda: self.store_reference_upload(source))

    async def store_reference_content_async(self, content: bytes) -> StoredImage:
        return await self._store_async(lambda: self.store_reference_content(content))

    def store_lora_thumbnail(self, source: BinaryIO) -> StoredImage:
        """Keep only a small shared display image, never the full-resolution image it came from.

        The source is a stored artifact rather than an upload: a LoRA's picture is derived from the
        full-resolution image of its Demo Reel, because deriving it from that image's own gallery
        thumbnail compressed the same pixels twice and the second pass is the blur. It is therefore
        read and decoded under the ceilings that let the artifact be stored, not the upload ones.
        """

        content = _read_limited(source, self.artifact_max_bytes)
        image = self._decode_image(
            content, max_pixels=self.artifact_max_pixels, require_static=True
        )
        if str(image.format or "").upper() not in {"PNG", "JPEG", "WEBP"}:
            raise AppError("upload_invalid", "LoRA images must be static PNG, JPEG, or WebP files.")
        thumb = ImageOps.exif_transpose(image)
        thumb = thumb.convert("RGBA" if "A" in thumb.getbands() else "RGB")
        # A LoRA card is shown larger than a gallery card, so it has its own cap instead of being
        # tied to the gallery thumbnail size. ``thumbnail`` never enlarges, which is what lets
        # lora_thumbnails tell a picture made under an older, smaller cap from one that simply has
        # no more pixels to give.
        edge = self.settings.lora_picture_max_edge
        thumb.thumbnail((edge, edge))
        buffer = io.BytesIO()
        thumb.save(buffer, format="WEBP", quality=DERIVED_WEBP_QUALITY, method=4)
        encoded = buffer.getvalue()
        relative = f"lora-images/{uuid.uuid4()}.webp"
        self._atomic_write(relative, encoded)
        return StoredImage(
            relative_path=relative,
            thumbnail_path=None,
            mime_type="image/webp",
            byte_size=len(encoded),
            width=thumb.width,
            height=thumb.height,
            sha256=hashlib.sha256(encoded).hexdigest(),
        )

    async def store_lora_thumbnail_async(self, source: BinaryIO) -> StoredImage:
        return await self._store_async(lambda: self.store_lora_thumbnail(source))

    def store_artifact(
        self, content: bytes, *, generation_id: str, kind: str = "image"
    ) -> StoredImage:
        if len(content) > self.artifact_max_bytes:
            raise AppError(
                "artifact_persistence_failed", "Generated artifact exceeds storage limits."
            )
        if kind != "image":
            relative = f"assets/{generation_id}/{uuid.uuid4()}.bin"
            sha256 = hashlib.sha256(content).hexdigest()
            self._atomic_write(relative, content)
            return StoredImage(
                relative_path=relative,
                thumbnail_path=None,
                mime_type="application/octet-stream",
                byte_size=len(content),
                width=0,
                height=0,
                sha256=sha256,
            )
        image = self._decode_image(content, max_pixels=self.artifact_max_pixels)
        detected_format = image.format or "PNG"
        mime = Image.MIME.get(detected_format, "image/png")
        extension = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}.get(
            mime, ".img"
        )
        relative = f"assets/{generation_id}/{uuid.uuid4()}{extension}"
        sha256 = hashlib.sha256(content).hexdigest()
        created_paths: list[str] = []
        try:
            self._atomic_write(relative, content)
            created_paths.append(relative)
            thumbnail = self._thumbnail(image, generation_id)
        except BaseException:
            # A thumbnail encoding/write failure must not strand an unowned original.
            self.delete_paths(created_paths)
            raise
        return StoredImage(
            relative_path=relative,
            thumbnail_path=thumbnail,
            mime_type=mime,
            byte_size=len(content),
            width=image.width,
            height=image.height,
            sha256=sha256,
        )

    async def store_artifact_async(
        self, content: bytes, *, generation_id: str, kind: str = "image"
    ) -> StoredImage:
        """Decode, hash, thumbnail, and durably write an artifact off the event loop."""

        return await self._store_async(
            lambda: self.store_artifact(content, generation_id=generation_id, kind=kind)
        )

    async def delete_stored_async(self, stored: StoredImage) -> None:
        await asyncio.to_thread(
            self.delete_paths,
            [path for path in (stored.relative_path, stored.thumbnail_path) if path],
        )

    async def _store_async(self, operation: Callable[[], StoredImage]) -> StoredImage:
        # Shield the thread future so request/worker cancellation cannot close an UploadFile or
        # abandon a durable write midway through the operation. If cancellation wins, wait for
        # the thread and remove any completed, as-yet-unowned files before propagating it.
        task = asyncio.create_task(asyncio.to_thread(operation))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            stored: StoredImage | None = None
            try:
                stored = await task
            except Exception:
                stored = None
            if stored is not None:
                await asyncio.shield(self.delete_stored_async(stored))
            raise

    def _decode_image(
        self,
        content: bytes,
        *,
        max_pixels: int | None = None,
        require_static: bool = False,
    ) -> Image.Image:
        limit = max_pixels or self.settings.upload_max_pixels
        try:
            with Image.open(io.BytesIO(content)) as probe:
                width, height = probe.size
                if width <= 0 or height <= 0 or width * height > limit:
                    raise AppError(
                        "upload_invalid",
                        f"Image exceeds the decompressed pixel limit of {limit:,} pixels.",
                    )
                if require_static and getattr(probe, "n_frames", 1) != 1:
                    raise AppError(
                        "upload_invalid",
                        "Animated or multi-frame reference images are not supported.",
                    )
                probe.verify()
            image = Image.open(io.BytesIO(content))
            if require_static and getattr(image, "n_frames", 1) != 1:
                raise AppError(
                    "upload_invalid", "Animated or multi-frame reference images are not supported."
                )
            image.load()
            return image
        except AppError:
            raise
        except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
            raise AppError("upload_invalid", "File is not a safely decodable image.") from exc

    def _thumbnail(self, image: Image.Image, generation_id: str) -> str:
        thumb = ImageOps.exif_transpose(image.copy())
        if thumb.mode not in {"RGB", "RGBA"}:
            thumb = thumb.convert("RGBA" if "A" in thumb.getbands() else "RGB")
        thumb.thumbnail((self.settings.thumbnail_max_edge, self.settings.thumbnail_max_edge))
        buffer = io.BytesIO()
        thumb.save(buffer, format="WEBP", quality=DERIVED_WEBP_QUALITY, method=4)
        relative = f"assets/{generation_id}/thumb-{uuid.uuid4()}.webp"
        self._atomic_write(relative, buffer.getvalue())
        return relative

    def open(self, relative_path: str) -> Path:
        candidate = (self.data_dir / relative_path).resolve()
        root = self.data_dir.resolve()
        if candidate == root or root not in candidate.parents:
            raise AppError("unsafe_path", "Stored asset path is unsafe.", status_code=404)
        if not candidate.is_file():
            raise AppError("not_found", "Stored asset is unavailable.", status_code=404)
        return candidate

    def read(self, relative_path: str) -> bytes:
        return self.open(relative_path).read_bytes()

    def delete_paths(self, relative_paths: list[str]) -> None:
        for relative in relative_paths:
            try:
                path = self.open(relative)
            except AppError:
                continue
            try:
                path.unlink(missing_ok=True)
                _remove_empty_parents(path.parent, self.data_dir)
            except OSError:
                continue

    def _atomic_write(self, relative_path: str, content: bytes) -> None:
        target = (self.data_dir / relative_path).resolve()
        root = self.data_dir.resolve()
        if root not in target.parents:
            raise AppError("unsafe_path", "Storage path escaped the application data directory.")
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_name(f".{target.name}.{uuid.uuid4()}.tmp")
        try:
            with temporary.open("wb") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            temporary.replace(target)
        finally:
            temporary.unlink(missing_ok=True)


def _read_limited(source: BinaryIO, maximum: int) -> bytes:
    output = bytearray()
    while True:
        chunk = source.read(min(1024 * 1024, maximum + 1 - len(output)))
        if not chunk:
            break
        output.extend(chunk)
        if len(output) > maximum:
            raise AppError("upload_too_large", f"Upload exceeds the {maximum:,}-byte limit.")
    if not output:
        raise AppError("upload_invalid", "Upload is empty.")
    return bytes(output)


def _normalize_mask(image: Image.Image) -> Image.Image:
    image = ImageOps.exif_transpose(image)
    if "A" in image.getbands():
        return image.getchannel("A")
    return image.convert("L")


def _remove_empty_parents(path: Path, root: Path) -> None:
    root = root.resolve()
    current = path.resolve()
    while root in current.parents and current != root:
        try:
            current.rmdir()
        except OSError:
            break
        current = current.parent
