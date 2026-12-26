from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

T = TypeVar("T", bound="CrawlPageMetadata")


@_attrs_define
class CrawlPageMetadata:
    """
    Attributes:
        url (str): The page's address, which `scrape` follows.
        source_url (str): The same requested address for the page.
        depth (int): Rows from the start page; 0 is the start page.
        screens_read (int): Screens read to reach the end of the page.
        reached_end (bool): Whether the page's end was seen.
        title (str | Unset):
        handle (str | Unset): The row handle of the row that opened the page: its list's
            address, its place from the list's top and the rows around it
            (`app://settings~at(13)after(personal-hotspot)before(control-centre)`).
            Absent on the start page and tab pages.
    """

    url: str
    source_url: str
    depth: int
    screens_read: int
    reached_end: bool
    title: str | Unset = UNSET
    handle: str | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        url = self.url

        source_url = self.source_url

        depth = self.depth

        screens_read = self.screens_read

        reached_end = self.reached_end

        title = self.title

        handle = self.handle

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "url": url,
                "sourceURL": source_url,
                "depth": depth,
                "screensRead": screens_read,
                "reachedEnd": reached_end,
            }
        )
        if title is not UNSET:
            field_dict["title"] = title
        if handle is not UNSET:
            field_dict["handle"] = handle

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        url = d.pop("url")

        source_url = d.pop("sourceURL")

        depth = d.pop("depth")

        screens_read = d.pop("screensRead")

        reached_end = d.pop("reachedEnd")

        title = d.pop("title", UNSET)

        handle = d.pop("handle", UNSET)

        crawl_page_metadata = cls(
            url=url,
            source_url=source_url,
            depth=depth,
            screens_read=screens_read,
            reached_end=reached_end,
            title=title,
            handle=handle,
        )

        crawl_page_metadata.additional_properties = d
        return crawl_page_metadata

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
