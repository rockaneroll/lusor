from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

if TYPE_CHECKING:
    from ..models.crawl_errors_errors_item import CrawlErrorsErrorsItem


T = TypeVar("T", bound="CrawlErrors")


@_attrs_define
class CrawlErrors:
    """
    Attributes:
        errors (list[CrawlErrorsErrorsItem]):
        robots_blocked (list[str]): Always empty; mobile apps have no robots.txt.
    """

    errors: list[CrawlErrorsErrorsItem]
    robots_blocked: list[str]
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        errors = []
        for errors_item_data in self.errors:
            errors_item = errors_item_data.to_dict()
            errors.append(errors_item)

        robots_blocked = self.robots_blocked

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "errors": errors,
                "robotsBlocked": robots_blocked,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.crawl_errors_errors_item import CrawlErrorsErrorsItem  # noqa: PLC0415

        d = dict(src_dict)
        errors = []
        _errors = d.pop("errors")
        for errors_item_data in _errors:
            errors_item = CrawlErrorsErrorsItem.from_dict(errors_item_data)

            errors.append(errors_item)

        robots_blocked = cast(list[str], d.pop("robotsBlocked"))

        crawl_errors = cls(
            errors=errors,
            robots_blocked=robots_blocked,
        )

        crawl_errors.additional_properties = d
        return crawl_errors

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
